import { isId, type Id } from '@koda/contracts/ids';
import type { WriteTx } from '../db';
import type { TaintStore } from '../guardrails';
import { invalidHistory, type PreparedHistory } from './history-data';
import { appendMessage } from './messages/append';
import type { EngineCtx } from './runs/context';

/** The rows of an imported history. `history-import.ts` and `history-staged.ts` say when. */

export type Remap = Pick<Map<string, string>, 'get'>;
export type Row = PreparedHistory['messages'][number];
export type Conversation = PreparedHistory['conversation'];
export type Session = PreparedHistory['sessions'][number];
export type Taint = Pick<TaintStore, 'raise'>;

export function mapped<P extends 'cnv' | 'ses' | 'msg'>(ids: Remap, prefix: P, id: string): Id<P> {
  const value = ids.get(id);
  if (!isId(prefix, value)) invalidHistory();
  return value;
}

export function insertConversation(
  ctx: EngineCtx,
  tx: WriteTx,
  ids: Remap,
  /** Null: the conversation stays hidden until its import publishes it. */
  agentId: string | null,
  source: Conversation,
) {
  const conversationId = mapped(ids, 'cnv', source.id),
    now = ctx.clock.now();
  const fork = source.forkedFromMessageId ? ids.get(source.forkedFromMessageId) : undefined;
  tx.conn
    .prepare(
      `insert into conversations(id,kind,title,lead_agent_id,origin,status,permission_mode,
    forked_from_message_id,archived_at,created_at,updated_at,deleted_at)
    values(?,'session',?,?,'import','archived','ask',?,?,?,?,?)`,
    )
    .run(
      conversationId,
      source.title,
      agentId,
      fork ?? null,
      now,
      now,
      now,
      agentId === null ? now : null,
    );
  if (agentId === null) return conversationId;
  ctx.record(tx, 'conversation.created', { conversationId, kind: 'session' }, 'system', {
    kind: 'conversation',
    id: conversationId,
  });
  return conversationId;
}

export function writeMessage(
  ctx: EngineCtx,
  tx: WriteTx,
  ids: Remap,
  agentId: Id<'agt'>,
  message: Row,
) {
  const messageId = mapped(ids, 'msg', message.id),
    sessionId = mapped(ids, 'ses', message.sessionId);
  const replyToId = message.replyToId ? ids.get(message.replyToId) : undefined;
  if (message.ord === undefined) invalidHistory();
  appendMessage(
    ctx.log,
    tx,
    sessionId,
    {
      messageId,
      ord: message.ord,
      copiedFromId: message.id,
      imported: true,
      author: message.author.kind === 'agent' ? { kind: 'agent', agentId } : message.author,
      blocks: message.blocks,
      ...(replyToId ? { replyToId } : {}),
    },
    'system',
  );
  if (
    message.attachments?.length ||
    message.blocks.some(
      (b) =>
        ('blobId' in b && b.blobId) ||
        ['cards', 'link', 'links', 'images', 'service'].includes(b.type),
    )
  ) {
    if (!ctx.attachments) invalidHistory();
    ctx.attachments.import(tx, messageId, message.attachments ?? []);
  }
}

/** The conversation that this one was forked from, when it came in the same archive. */
export function parentOf(ids: Remap, source: Conversation, conversationId: string) {
  const parent = source.parentConversationId ? ids.get(source.parentConversationId) : undefined;
  if (parent === conversationId) invalidHistory();
  return parent;
}

export function openSession(
  ctx: EngineCtx,
  tx: WriteTx,
  ids: Remap,
  conversationId: string,
  session: Session,
) {
  const id = mapped(ids, 'ses', session.id),
    now = ctx.clock.now();
  const written = tx.conn.prepare('select 1 from sessions where id=? and conversation_id=?');
  const prior = session.parentSessionId && ids.get(session.parentSessionId);
  const parentSessionId = prior && written.get(prior, conversationId) ? prior : null;
  const seed = parentSessionId ? 'inherit' : 'empty';
  tx.conn
    .prepare(
      `insert into sessions(id,conversation_id,status,seed,parent_session_id,opened_reason,created_at,closed_at)
     values(?,?,'closed',?,?,'import',?,?)`,
    )
    .run(id, conversationId, seed, parentSessionId, now, now);
  ctx.log.append(tx, id, {
    type: 'session.opened',
    principal: 'system',
    payload: { reason: 'import', seed, ...(parentSessionId ? { parentSessionId } : {}) },
  });
}

export function closeSession(
  ctx: EngineCtx,
  tx: WriteTx,
  ids: Remap,
  taint: Taint,
  session: Session,
) {
  const id = mapped(ids, 'ses', session.id);
  ctx.log.append(tx, id, {
    type: 'session.closed',
    principal: 'system',
    payload: { reason: 'import' },
  });
  taint.raise(id, 'tainted', 'import', tx);
}
