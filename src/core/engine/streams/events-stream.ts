import type { SessionCursor } from '@koda/contracts/entities/message';
import {
  LiveSnapshotItemSchema,
  type SessionStreamItem,
} from '@koda/contracts/entities/session-events';
import { STREAM_LIMITS } from '@koda/contracts/rpc/feed';
import { KodaError, toIso } from '../../kernel';
import { READ_PAGE, toEventItem } from '../log/log';
import type { EngineCtx } from '../runs/context';
import { liveFactsOf } from '../runs/live';
import { NON_TERMINAL_SQL, type RunRow } from '../runs/rows';
import { transcriptHead, ensureActive, readSession } from '../sessions/sessions';
import { readMirror } from '../mirror/rows';
import { pendingItem } from '../mirror/view';
import { createCursorPositions } from './cursor-positions';
import type { LiveItem } from './hub';
import { Waker } from '../../kernel';

/**
 * `sessions.events` (L06 §5.2). Subscribes to the live hub first and buffers, replays persisted
 * events after `after` in pages of 500, sends `live.snapshot` (open runs and the in-memory text of
 * every streaming block), then flushes the buffer dropping events already sent and deltas the
 * snapshot covers. A cursor of a closed session gets that session's remaining events, then
 * `session.switched`, then the active session from seq 0. A cursor beyond `last_seq` (restored
 * data) gets `resync`. When the subscriber's credit is spent it gets `lagged { resumeAfter }` and
 * the stream ends (L01 §5.7); resubscribing with `after: resumeAfter` continues exactly. A
 * `heartbeat` follows 15 s without items. Items count against the credit at growing positions;
 * `streams.ack { sessionId, seq }` maps back to them through `cursor-positions.ts`.
 */

/** The credit window of the subscription (L01 §5.7; structurally `api`'s `StreamCredit`). */
export interface EventsCredit {
  exhausted(): boolean;
  sent(position: number, bytes: number): void;
  /** Installs how an acknowledged `{ sessionId, seq }` maps to a sent position. */
  mapCursor?(position: (cursor: unknown) => number | undefined): void;
}

export interface EventsOptions {
  conversationId: string;
  after?: SessionCursor | undefined;
  signal: AbortSignal;
  credit?: EventsCredit | undefined;
}

const MAX_SNAPSHOT_RUNS = 32;

function snapshotRuns(ctx: EngineCtx, conversationId: string) {
  const rows = ctx.db.conn
    .prepare(
      `select * from runs where conversation_id = ? and status in ${NON_TERMINAL_SQL}
        order by queue_ord limit ?`,
    )
    .all(conversationId, MAX_SNAPSHOT_RUNS) as RunRow[];
  return rows.map((row) => liveFactsOf(ctx, row));
}

/** Every persisted event of `sessionId` after `afterSeq`, read in pages of 500. */
function* logTail(
  ctx: EngineCtx,
  sessionId: SessionCursor['sessionId'],
  afterSeq: number,
): Generator<readonly [SessionStreamItem, SessionCursor]> {
  let seq = afterSeq;
  for (;;) {
    const page = ctx.log.read(sessionId, seq, READ_PAGE);
    for (const event of page) {
      seq = event.seq;
      yield [toEventItem(event), { sessionId, seq: event.seq }];
    }
    if (page.length < READ_PAGE) return;
  }
}

export async function* sessionEvents(
  ctx: EngineCtx,
  options: EventsOptions,
): AsyncGenerator<SessionStreamItem> {
  const { conversationId, signal } = options;
  const exists = ctx.db.conn
    .prepare('select 1 from conversations where id = ? and deleted_at is null')
    .get(conversationId);
  if (!exists) throw new KodaError('conversation.not_found', { params: { id: conversationId } });

  const buffer: LiveItem[] = [];
  const waker = new Waker<'live'>(ctx.clock);
  const off = ctx.hub.subscribe(conversationId, (items) => {
    buffer.push(...items);
    waker.notify('live');
  });
  let lastFrameAt = ctx.clock.now();
  /** Where the client is: the session it reads and the last seq it has of it. */
  let at: SessionCursor;
  /** Text length per streaming block the snapshot already gave (deltas before it are dropped). */
  const covered = new Map<string, number>();
  const positions = createCursorPositions();
  options.credit?.mapCursor?.((cursor) => positions.positionOf(cursor));
  let sentCount = 0;

  /** Counts `item` against the credit; `cursor` is where the client is once it applied it. */
  const emit = (item: SessionStreamItem, cursor?: SessionCursor): SessionStreamItem | 'lagged' => {
    if (options.credit?.exhausted()) return 'lagged';
    sentCount += 1;
    options.credit?.sent(sentCount, JSON.stringify(item).length);
    if (cursor) positions.note(cursor, sentCount);
    lastFrameAt = ctx.clock.now();
    return item;
  };
  const lagged = (): SessionStreamItem => ({
    kind: 'lagged',
    resumeAfter: { ...at },
  });

  try {
    const active =
      transcriptHead(ctx.db, conversationId) ??
      ctx.db.write((tx) => ensureActive(ctx, tx, conversationId, 'system'));
    const after = options.after;
    const from = after ? readSession(ctx.db, after.sessionId) : undefined;
    if (after && (!from || from.conversation_id !== conversationId || after.seq > from.last_seq)) {
      yield {
        kind: 'resync',
        head: { sessionId: active.id, seq: active.last_seq },
      };
      at = { sessionId: active.id, seq: active.last_seq };
    } else {
      at = after
        ? { sessionId: after.sessionId, seq: after.seq }
        : { sessionId: active.id, seq: active.last_seq };
    }

    // Persisted events (step 2), crossing to the active session when the cursor is older (step 6).
    for (;;) {
      for (;;) {
        // The head is read before the page (adv-m3 engine #3): a seq at or below it that the page
        // skips is a tombstoned or pruned row; anything appended while the page is yielded has a
        // higher seq and arrives through the live buffer.
        const head = ctx.log.lastSeq(at.sessionId);
        const page = ctx.log.read(at.sessionId, at.seq, READ_PAGE);
        for (const event of page) {
          const out = emit(toEventItem(event), { sessionId: at.sessionId, seq: event.seq });
          if (out === 'lagged') {
            yield lagged();
            return;
          }
          yield out;
          at = { sessionId: at.sessionId, seq: event.seq };
        }
        // Tombstoned rows are skipped by `read`: move past them too.
        if (page.length < READ_PAGE) {
          at = { sessionId: at.sessionId, seq: Math.max(at.seq, head) };
          break;
        }
      }
      const now = transcriptHead(ctx.db, conversationId);
      if (!now || now.id === at.sessionId) break;
      const switched = emit(
        {
          kind: 'session.switched',
          fromSessionId: at.sessionId,
          toSessionId: now.id,
          reason: now.opened_reason,
        },
        { sessionId: now.id, seq: 0 },
      );
      if (switched === 'lagged') {
        yield lagged();
        return;
      }
      yield switched;
      at = { sessionId: now.id, seq: 0 };
    }

    // Live snapshot (step 3).
    const streaming = ctx.hub.streamingIn(at.sessionId).map((block) => {
      covered.set(`${block.messageId}:${block.blockIndex}`, block.text.length);
      return { messageId: block.messageId, blockIndex: block.blockIndex, text: block.text };
    });
    const snapshot = emit(
      LiveSnapshotItemSchema.parse({
        kind: 'live.snapshot',
        asOf: { sessionId: at.sessionId, seq: at.seq },
        runs: snapshotRuns(ctx, conversationId),
        streaming,
      }),
      { ...at },
    );
    if (snapshot === 'lagged') {
      yield lagged();
      return;
    }
    yield snapshot;

    // What waits for the host of a mirror (L06 §5.17). Later changes come as whole lists too.
    if (readMirror(ctx.db, at.sessionId)) {
      const waiting = emit(pendingItem(ctx, at.sessionId));
      if (waiting === 'lagged') {
        yield lagged();
        return;
      }
      yield waiting;
    }

    // Live (step 4).
    while (!signal.aborted) {
      while (buffer.length > 0) {
        const item = buffer.shift();
        if (!item) break;
        if (item.kind === 'event') {
          if (item.sessionId !== at.sessionId || item.seq <= at.seq) continue;
          const out = emit(item, { sessionId: item.sessionId, seq: item.seq });
          if (out === 'lagged') {
            yield lagged();
            return;
          }
          yield out;
          at = { sessionId: at.sessionId, seq: item.seq };
        } else if (item.kind === 'tool.output' || item.kind === 'session.pending') {
          // Live tool output (L08 §3.4) and what waits: only for the session the client reads;
          // never replayed.
          if (item.sessionId !== at.sessionId) continue;
          const out = emit(item);
          if (out === 'lagged') {
            yield lagged();
            return;
          }
          yield out;
        } else if (item.kind === 'delta') {
          const seen = covered.get(`${item.messageId}:${item.blockIndex}`);
          if (seen !== undefined && item.offset + item.text.length <= seen) continue;
          const out = emit(item);
          if (out === 'lagged') {
            yield lagged();
            return;
          }
          yield out;
        } else {
          if (item.toSessionId === at.sessionId) continue;
          // Events of the closing session not yet delivered come first, then the switch, then
          // the new session's events (they may already be in the buffer or only in the log). Both
          // are read page after page (adv-m3 engine #16): a crossing is never cut at 500.
          const crossing = [
            ...logTail(ctx, at.sessionId, at.seq),
            [item, { sessionId: item.toSessionId, seq: 0 }] as const,
            ...logTail(ctx, item.toSessionId, 0),
          ];
          for (const [next, cursor] of crossing) {
            const out = emit(next, cursor);
            if (out === 'lagged') {
              yield lagged();
              return;
            }
            yield out;
            at = cursor;
          }
        }
      }
      const reason = await waker.wait(
        STREAM_LIMITS.heartbeatMs - (ctx.clock.now() - lastFrameAt),
        signal,
      );
      if (reason === 'abort') break;
      if (reason === 'timeout') {
        lastFrameAt = ctx.clock.now();
        yield { kind: 'heartbeat', at: toIso(lastFrameAt) };
      }
    }
  } finally {
    off();
  }
}
