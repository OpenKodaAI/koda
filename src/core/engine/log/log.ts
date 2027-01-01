import {
  SESSION_EVENT_PAYLOADS,
  SESSION_EVENT_VERSION,
  SessionEventItemSchema,
  type SessionEventItem,
} from '@koda/contracts/entities/session-events';
import { KodaError, toIso, type Clock } from '../../kernel';
import type { Db, WriteTx } from '../../db';
import type { LiveHub } from '../streams/hub';
import type { SessionLog, StoredEvent } from '../runs/ports';
import { upcast } from './upcast';

/**
 * The session log (L06 §2.4): one writer transaction assigns `seq = sessions.last_seq + 1`,
 * inserts the row, runs the projector (§5.9) and, after commit, publishes the item live (§5.2).
 * Payloads are validated against their `(type, v)` schema and capped at 64 KB (larger content is
 * split by the caller: `messages/append.ts`). The two permitted mutations (§5.1 step 3, §5.16.1)
 * are `deleteSnapshots` and `scrubMessage`.
 */

export const PAYLOAD_MAX_BYTES = 65_536;
export const READ_PAGE = 500;

export type Projector = (tx: WriteTx, event: StoredEvent, conversationId: string) => void;

export interface EventRow {
  session_id: string;
  seq: number;
  type: string;
  v: number;
  at: number;
  principal: string;
  run_id: string | null;
  step_id: string | null;
  message_id: string | null;
  payload: string;
}

const COLUMNS = 'session_id, seq, type, v, at, principal, run_id, step_id, message_id, payload';

/** An event of the log of a host. The number, the time and the author are the host's. */
export type ForeignEvent = Omit<StoredEvent, 'sessionId' | 'v'>;

export interface EngineLog extends SessionLog {
  /**
   * Writes an event of a host into its mirror (L24b §5.16). `append` refuses such a session: its
   * numbers are the host's, so an event of this Core would take the place of one of them.
   */
  copy(tx: WriteTx, sessionId: string, event: ForeignEvent): StoredEvent;
  /** The numbers up to here are known, though the last ones have no event. */
  advance(tx: WriteTx, sessionId: string, seq: number): void;
  /** Rows with `seq > afterSeq` including tombstones (rebuild, fork copy). */
  readAll(sessionId: string, afterSeq: number, limit: number): StoredEvent[];
  deleteSnapshots(tx: WriteTx, messageId: string): void;
  /** Rewrites every content payload of the message to a tombstone (L06 §5.16.1). */
  scrubMessage(tx: WriteTx, messageId: string): void;
  conversationOf(sessionId: string): string;
}

export function toStored(row: EventRow): StoredEvent | undefined {
  const result = upcast({ type: row.type, v: row.v, payload: JSON.parse(row.payload) });
  if (result.kind === 'ignored') return undefined;
  return {
    sessionId: row.session_id,
    seq: row.seq,
    type: result.type,
    v: SESSION_EVENT_VERSION,
    at: row.at,
    principal: row.principal,
    runId: row.run_id,
    stepId: row.step_id,
    messageId: row.message_id,
    payload: result.payload,
    tombstone: result.kind === 'tombstone',
  };
}

export function toEventItem(event: StoredEvent): SessionEventItem {
  return SessionEventItemSchema.parse({
    kind: 'event',
    sessionId: event.sessionId,
    seq: event.seq,
    type: event.type,
    v: event.v,
    at: toIso(event.at),
    runId: event.runId,
    payload: event.payload,
  });
}

/** Fields of `message.created` a tombstone keeps: no content, enough to project the row. */
const KEPT_ON_TOMBSTONE = ['ord', 'author', 'runId', 'replyToId', 'copiedFromId'] as const;

export function createSessionLog(deps: {
  db: Db;
  clock: Clock;
  hub: LiveHub;
  project: Projector;
  /** After the commit of an event. A host tells its desktop that there is more to read. */
  logged?: ((sessionId: string) => void) | undefined;
}): EngineLog {
  const { db, clock, hub } = deps;
  const sessionStmt = db.conn.prepare(
    'select conversation_id, last_seq, sync_state from sessions where id = ?',
  );
  const insert = db.conn.prepare(
    `insert into session_events (${COLUMNS}) values (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  );
  const bump = db.conn.prepare('update sessions set last_seq = ? where id = ?');
  const readStmt = db.conn.prepare(
    `select ${COLUMNS} from session_events where session_id = ? and seq > ? order by seq limit ?`,
  );

  const session = (id: string) => {
    const row = sessionStmt.get(id) as
      { conversation_id: string; last_seq: number; sync_state: string | null } | undefined;
    if (!row) throw new KodaError('session.not_found', { params: { id } });
    return row;
  };

  const readAll = (sessionId: string, afterSeq: number, limit: number): StoredEvent[] =>
    (readStmt.all(sessionId, afterSeq, limit) as EventRow[]).flatMap((row) => toStored(row) ?? []);

  function write(tx: WriteTx, event: StoredEvent, conversationId: string) {
    const json = JSON.stringify(event.payload);
    if (Buffer.byteLength(json, 'utf8') > PAYLOAD_MAX_BYTES) {
      throw new KodaError('core.internal', { detail: `${event.type} payload over 64 KB` });
    }
    insert.run(
      event.sessionId,
      event.seq,
      event.type,
      event.v,
      event.at,
      event.principal,
      event.runId,
      event.stepId,
      event.messageId,
      json,
    );
    bump.run(event.seq, event.sessionId);
    deps.project(tx, event, conversationId);
    if (deps.logged) tx.afterCommit(() => deps.logged?.(event.sessionId));
    // An unpublished import may contain gigabytes. A future subscriber reads the durable log.
    if (!event.tombstone && hub.needsDelivery(conversationId))
      tx.afterCommit(() => hub.publish(conversationId, toEventItem(event)));
    return event;
  }

  return {
    append(tx, sessionId, input) {
      const parsed = SESSION_EVENT_PAYLOADS[input.type].safeParse(input.payload);
      if (!parsed.success) {
        const paths = parsed.error.issues.map((i) => i.path.join('.') || '(root)').join(', ');
        throw new KodaError('core.internal', { detail: `invalid ${input.type} at ${paths}` });
      }
      const { conversation_id: conversationId, last_seq: lastSeq, sync_state } = session(sessionId);
      if (sync_state !== null && sync_state !== 'detached')
        throw new KodaError('core.internal', { detail: `${input.type} in the log of a host` });
      const event: StoredEvent = {
        sessionId,
        seq: lastSeq + 1,
        type: input.type,
        v: SESSION_EVENT_VERSION,
        at: clock.now(),
        principal: input.principal,
        runId: input.runId ?? null,
        stepId: input.stepId ?? null,
        messageId: input.messageId ?? null,
        payload: parsed.data as Record<string, unknown>,
        tombstone: false,
      };
      return write(tx, event, conversationId);
    },
    copy(tx, sessionId, event) {
      const { conversation_id: conversationId, last_seq: lastSeq, sync_state } = session(sessionId);
      if ((sync_state !== 'behind' && sync_state !== 'live') || event.seq <= lastSeq)
        throw new KodaError('core.internal', { detail: `cannot copy ${event.type}` });
      return write(tx, { ...event, sessionId, v: SESSION_EVENT_VERSION }, conversationId);
    },
    advance(_tx, sessionId, seq) {
      if (session(sessionId).last_seq < seq) bump.run(seq, sessionId);
    },
    read: (sessionId, afterSeq, limit) =>
      readAll(sessionId, afterSeq, limit).filter((event) => !event.tombstone),
    readAll,
    lastSeq: (sessionId) => session(sessionId).last_seq,
    conversationOf: (sessionId) => session(sessionId).conversation_id,
    deleteSnapshots(tx, messageId) {
      tx.conn
        .prepare(
          "delete from session_events where message_id = ? and type = 'message.block_snapshot'",
        )
        .run(messageId);
    },
    scrubMessage(tx, messageId) {
      const rows = tx.conn
        .prepare(
          `select session_id, seq, type, payload from session_events
            where message_id = ? and type in ('message.created', 'message.block_snapshot',
              'message.block_closed', 'message.block_updated', 'message.work_updated',
              'message.blocks_discarded')`,
        )
        .all(messageId) as Pick<EventRow, 'session_id' | 'seq' | 'type' | 'payload'>[];
      const update = tx.conn.prepare(
        'update session_events set payload = ? where session_id = ? and seq = ?',
      );
      for (const row of rows) {
        const old = JSON.parse(row.payload) as Record<string, unknown>;
        const kept: Record<string, unknown> = { messageId, tombstone: true };
        if (row.type === 'message.created') {
          for (const key of KEPT_ON_TOMBSTONE) if (old[key] !== undefined) kept[key] = old[key];
        } else if (typeof old['index'] === 'number') {
          kept['index'] = old['index'];
        }
        update.run(JSON.stringify(kept), row.session_id, row.seq);
      }
    },
  };
}
