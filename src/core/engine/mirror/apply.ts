import * as z from 'zod';
import { permissionModeRank } from '@koda/contracts/entities/common';
import { MessageAuthorSchema } from '@koda/contracts/entities/message';
import {
  HoldReasonSchema,
  MessageIdSchema,
  RunIdSchema,
  RunStateSchema,
} from '@koda/contracts/entities/session';
import { SESSION_EVENT_PAYLOADS } from '@koda/contracts/entities/session-events';
import type { MirroredEvent } from '@koda/contracts/link/hostlink-runs';
import { attempt, type WriteTx } from '../../db';
import { KodaError } from '../../kernel';
import { isTombstone, upcast } from '../log/upcast';
import type { EngineCtx } from '../runs/context';
import { requireRun } from '../runs/rows';
import { keepComputers, keepShown } from './cards';
import { createIdCheck } from './ids';
import type { MirrorPage, MirrorResult } from './ports';
import { Refused } from './refused';
import { readMirror } from './rows';
import { moveMirrored } from './state';
import { ownWorkers } from './workers';

/**
 * Writes one page of the log of a host into its mirror (L24b §5.16, §5.27): the numbers follow the
 * ones here, every payload has the shape of its type, and every id is new or of that host. A page
 * that fails leaves nothing behind. The same projector as for a local event builds the messages.
 */

const Count = z.int().min(0);
/** What a deletion leaves of a payload (L06 §5.16.1). */
const TombstoneSchema = z.strictObject({
  tombstone: z.literal(true),
  messageId: MessageIdSchema,
  ord: Count.optional(),
  author: MessageAuthorSchema.optional(),
  runId: RunIdSchema.optional(),
  replyToId: MessageIdSchema.optional(),
  index: Count.optional(),
});
const MoveSchema = z.object({
  runId: RunIdSchema,
  from: RunStateSchema,
  to: RunStateSchema,
  holdReason: HoldReasonSchema.optional(),
  holdUntil: z.iso.datetime().optional(),
  errorCode: z.string().max(128).optional(),
  errorParams: z.record(z.string(), z.union([z.string(), z.number()])).optional(),
});

const ChangeSchema = z.object({
  from: z.string(),
  to: z.string(),
  reason: z.string(),
  resetsAt: z.iso.datetime().optional(),
});

/** These name sessions of the host, which nobody here can open. */
const THERE = ['parentSessionId', 'parentSeq', 'predecessorSessionId', 'copiedFrom'] as const;

function payloadOf(event: MirroredEvent): Record<string, unknown> {
  if (isTombstone(event.payload)) {
    const parsed = TombstoneSchema.safeParse(event.payload);
    if (parsed.success) return parsed.data;
  } else {
    const result = upcast(event);
    if (result.kind === 'event') return result.payload;
  }
  throw new Refused('invalid_page', event.type);
}

/** The numbers of the page and the ones the host left out fill the log without a gap (R4880). */
function lastOf(page: MirrorPage, after: number): number {
  const parts = [
    ...page.events.map(({ seq }) => [seq, seq] as const),
    ...page.skipped.map(([from, to]) => [from, to] as const),
  ].sort((a, b) => a[0] - b[0]);
  let last = after;
  for (const [from, to] of parts) {
    if (from !== last + 1 || to < from) throw new Refused('invalid_page', `gap at ${last + 1}`);
    last = to;
  }
  return last;
}

export function createMirrorPages(ctx: EngineCtx) {
  /** The names that this desktop gives, in place of the ones the host wrote. */
  function named(
    tx: WriteTx,
    page: MirrorPage,
    conversationId: string,
    event: MirroredEvent,
    payload: Record<string, unknown>,
    inConversation: (id: string) => boolean,
  ) {
    const out = ownWorkers(tx, page, payload);
    if (event.type === 'session.opened') for (const field of THERE) delete out[field];
    if (event.type !== 'message.created') return out;
    if (out['copiedFromId'] || out['imported']) throw new Refused('invalid_page', 'copied message');
    if (typeof out['replyToId'] === 'string' && !inConversation(out['replyToId']))
      delete out['replyToId'];
    const author = MessageAuthorSchema.safeParse(out['author']);
    if (author.success && author.data.kind === 'agent') {
      const agentId = event.runId
        ? requireRun(tx, event.runId).agent_id
        : (tx.conn
            .prepare('select lead_agent_id from conversations where id = ?')
            .pluck()
            .get(conversationId) as string);
      out['author'] = { ...author.data, agentId };
    }
    return out;
  }

  function moved(tx: WriteTx, page: MirrorPage, event: MirroredEvent, payload: unknown) {
    const move = MoveSchema.parse(payload);
    const row = requireRun(tx, move.runId);
    if (row.session_id !== page.sessionId) throw new Refused('invalid_page', move.runId);
    moveMirrored(ctx, tx, row, {
      to: move.to,
      from: move.from,
      holdReason: move.holdReason,
      holdUntil: move.holdUntil ? Date.parse(move.holdUntil) : null,
      errorCode: move.errorCode,
      errorParams: move.errorParams,
      at: Date.parse(event.at),
      principal: event.principal,
      origin: `host:${page.hostId}`,
    });
    ctx.hosts?.moved(tx, move.runId, move.to);
  }

  /** The run is there now. Until then it was held for the link. */
  function arrived(tx: WriteTx, page: MirrorPage, event: MirroredEvent, runId: string) {
    const row = requireRun(tx, runId);
    if (row.status !== 'held' || row.hold_reason !== 'offline') return;
    moveMirrored(ctx, tx, row, {
      to: 'queued',
      at: Date.parse(event.at),
      principal: event.principal,
      origin: `host:${page.hostId}`,
    });
  }

  /** The run works with another model of its bundle, as it does here after a fallback. */
  function fell(tx: WriteTx, runId: string | null, payload: Record<string, unknown>) {
    const change = ChangeSchema.parse(payload);
    if (runId === null || !ctx.hosts?.fell(tx, runId, change)) return;
    tx.conn
      .prepare('update runs set model_id = ?, provider_connection_id = ? where id = ?')
      .run(change.to, change.to.slice(0, change.to.indexOf(':')), runId);
  }

  /** The host guarantees less than this desktop expected. A host only ever lowers a mode. */
  function capped(tx: WriteTx, payload: Record<string, unknown>) {
    const { runId, mode } = SESSION_EVENT_PAYLOADS['runtime.full_access_capped'].parse(payload);
    if (permissionModeRank(mode) >= permissionModeRank('full-access')) return;
    tx.conn
      .prepare(
        "update runs set permission_mode = ? where id = ? and permission_mode = 'full-access'",
      )
      .run(mode, runId);
  }

  function deleted(tx: WriteTx, page: MirrorPage, conversationId: string, event: MirroredEvent) {
    const messageId = String(event.payload['messageId']);
    ctx.log.scrubMessage(tx, messageId);
    ctx.attachments?.release?.(tx, messageId);
    tx.conn
      .prepare("delete from blob_refs where owner_kind = 'message' and owner_id = ?")
      .run(messageId);
    ctx.record(
      tx,
      'message.deleted',
      { messageId, conversationId },
      event.principal,
      { kind: 'message', id: messageId },
      `host:${page.hostId}`,
    );
  }

  /** What follows an event besides its projection. */
  function follow(
    tx: WriteTx,
    page: MirrorPage,
    conversationId: string,
    event: MirroredEvent,
    payload: Record<string, unknown>,
  ) {
    const id = String(payload['messageId']);
    switch (event.type) {
      case 'message.created':
        if ((payload['author'] as { kind: string } | undefined)?.kind !== 'agent')
          ctx.hosts?.shown(tx, page.sessionId, id);
        return;
      case 'message.completed':
        // The host removed them from its own log with this event.
        return ctx.log.deleteSnapshots(tx, id);
      case 'message.deleted':
        return deleted(tx, page, conversationId, event);
      case 'run.queued':
        arrived(tx, page, event, String(payload['runId']));
        tx.conn
          .prepare('update runs set input_message_id = coalesce(?, input_message_id) where id = ?')
          .run(payload['inputMessageId'] ?? null, payload['runId']);
        return;
      case 'run.state_changed':
        return moved(tx, page, event, payload);
      case 'model.fallback':
        return fell(tx, event.runId, payload);
      case 'runtime.full_access_capped':
        return capped(tx, payload);
      case 'step.started':
      case 'tool.requested':
        tx.conn
          .prepare('update runs set steps_count = steps_count + 1 where id = ?')
          .run(event.runId);
        return;
      default:
        return;
    }
  }

  function write(tx: WriteTx, page: MirrorPage): number {
    const mirror = readMirror(tx, page.sessionId);
    if (!mirror || mirror.host_id !== page.hostId || mirror.sync_state === 'detached')
      throw new KodaError('session.not_found', { params: { id: page.sessionId } });
    const last = lastOf(page, mirror.last_seq);
    const ids = createIdCheck(tx, page);
    const messages = new Set<string>();
    for (const event of page.events) {
      const payload = payloadOf(event);
      ids.check(event, payload);
      const own = named(tx, page, mirror.conversation_id, event, payload, ids.inConversation);
      const messageId = own['messageId'];
      const stepId = own['stepId'];
      ctx.log.copy(tx, page.sessionId, {
        seq: event.seq,
        type: event.type,
        at: Date.parse(event.at),
        principal: event.principal,
        runId: event.runId,
        stepId: typeof stepId === 'string' ? stepId : null,
        messageId: typeof messageId === 'string' ? messageId : null,
        payload: own,
        tombstone: own['tombstone'] === true,
      });
      if (typeof messageId === 'string' && event.type.startsWith('message.')) {
        messages.add(messageId);
        // Before the run lets go of them: what it carried there is the message's own (R5319).
        ctx.mirrorFiles?.copied(tx, page.sessionId, messageId, event.files ?? []);
      }
      follow(tx, page, mirror.conversation_id, event, own);
      keepShown(ctx, tx, page, mirror.conversation_id, event);
      keepComputers(ctx, tx, page, { ...event, payload });
    }
    ctx.log.advance(tx, page.sessionId, last);
    for (const id of messages) ctx.mirrorFiles?.pictures(tx, page.sessionId, id);
    if (page.events.length) ctx.touch(tx, mirror.conversation_id);
    return last;
  }

  /** The page is a part of the transaction that fails alone, so pages of others can share it. */
  return (tx: WriteTx, page: MirrorPage): MirrorResult => {
    try {
      return { lastSeq: attempt(tx, () => write(tx, page)) };
    } catch (error) {
      if (error instanceof Refused) return { refused: error.reason, detail: error.message };
      throw error;
    }
  };
}
