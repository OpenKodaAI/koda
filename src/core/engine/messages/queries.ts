import type { MessageEntity, MessagesPage, SessionCursor } from '@koda/contracts/entities/message';
import { SessionCursorSchema } from '@koda/contracts/entities/message';
import { KodaError } from '../../kernel';
import type { Db } from '../../db';
import type { EngineCtx } from '../runs/context';
import { transcriptSessions } from '../sessions/transcript';
import { hiddenMessages, pendingMessages } from '../mirror/view';
import { transcriptHead, ensureActive, readSession } from '../sessions/sessions';
import { requireMessage, toMessages, type MessageRow } from './rows';

/**
 * `messages.list`, `messages.around` and `messages.versions` (L06 §3.1). Without `sessionId` the
 * transcript is the active session plus the sessions it continues (`inherit` parents of a rewind,
 * the predecessor of a `handoff`): after a `/clear` only the new session shows, and the previous
 * one is read with `sessionId` (§5.6, criterion 24). Superseded versions are left out (read through
 * `versions`); rewound messages stay in the page for the client to fold. `asOf` is the active
 * session's head read before the rows on the same connection, so `sessions.events({ after: asOf
 * })` continues exactly where the page ends (§5.2).
 */

function conversationExists(db: Pick<Db, 'conn'>, id: string): void {
  const found = db.conn
    .prepare('select 1 from conversations where id = ? and deleted_at is null')
    .get(id);
  if (!found) throw new KodaError('conversation.not_found', { params: { id } });
}

/** The read point; a conversation without a session gets its first one here (§2.2). */
export function asOf(ctx: EngineCtx, conversationId: string): SessionCursor {
  const session =
    transcriptHead(ctx.db, conversationId) ??
    ctx.db.write((tx) => ensureActive(ctx, tx, conversationId, 'system'));
  return SessionCursorSchema.parse({ sessionId: session.id, seq: session.last_seq });
}

export interface ListInput {
  conversationId: string;
  sessionId?: string | undefined;
  before?: number | undefined;
  limit: number;
}

function scopeOf(db: Pick<Db, 'conn'>, conversationId: string, sessionId?: string): string[] {
  if (!sessionId) return transcriptSessions(db, conversationId);
  const owner = readSession(db, sessionId)?.conversation_id;
  if (owner !== conversationId) {
    throw new KodaError('session.not_found', { params: { id: sessionId } });
  }
  return [sessionId];
}

/** A message whose deletion is only owed to its host is already a deleted one here (L24b §5.24). */
function shown(ctx: EngineCtx, rows: readonly MessageRow[]): MessageEntity[] {
  const gone = new Set(hiddenMessages(ctx, [...new Set(rows.map((row) => row.session_id))]));
  return toMessages(
    ctx,
    rows.map((row) => (gone.has(row.id) ? { ...row, status: 'deleted', blocks: '[]' } : row)),
  );
}

const IN_SCOPE = "session_id in (select value from json_each(?)) and status <> 'superseded'";

export function listMessages(ctx: EngineCtx, input: ListInput): MessagesPage {
  conversationExists(ctx.db, input.conversationId);
  const cursor = asOf(ctx, input.conversationId);
  const scope = JSON.stringify(scopeOf(ctx.db, input.conversationId, input.sessionId));
  const rows = ctx.db.conn
    .prepare(`select * from messages where ${IN_SCOPE} and ord < ? order by ord desc limit ?`)
    .all(scope, input.before ?? Number.MAX_SAFE_INTEGER, input.limit + 1) as MessageRow[];
  const more = rows.length > input.limit;
  const page = rows.slice(0, input.limit).reverse();
  // The newest page of a session on a host ends with what the host has not shown (L06 §5.17).
  const waiting =
    input.before === undefined && (!input.sessionId || input.sessionId === cursor.sessionId)
      ? pendingMessages(ctx, cursor.sessionId)
      : [];
  return {
    items: [...shown(ctx, page), ...waiting],
    nextCursor: more && page[0] ? page[0].ord : null,
    asOf: cursor,
  };
}

/** `messages.around`: the target centred among the messages of its own transcript (§5.18). */
export function aroundMessage(
  ctx: EngineCtx,
  input: { conversationId: string; messageId: string; before: number; after: number },
): MessagesPage {
  conversationExists(ctx.db, input.conversationId);
  const cursor = asOf(ctx, input.conversationId);
  const target = requireMessage(ctx.db, input.messageId);
  if (target.conversation_id !== input.conversationId) {
    throw new KodaError('message.not_found', { params: { id: input.messageId } });
  }
  const chain = transcriptSessions(ctx.db, input.conversationId);
  const scope = JSON.stringify(chain.includes(target.session_id) ? chain : [target.session_id]);
  const earlier = ctx.db.conn
    .prepare(`select * from messages where ${IN_SCOPE} and ord < ? order by ord desc limit ?`)
    .all(scope, target.ord, input.before + 1) as MessageRow[];
  const later = ctx.db.conn
    .prepare(`select * from messages where ${IN_SCOPE} and ord > ? order by ord limit ?`)
    .all(scope, target.ord, input.after) as MessageRow[];
  const more = earlier.length > input.before;
  const head = earlier.slice(0, input.before).reverse();
  const waiting =
    target.session_id === cursor.sessionId || chain.includes(target.session_id)
      ? pendingMessages(ctx, cursor.sessionId).slice(0, input.after - later.length)
      : [];
  return {
    items: [...shown(ctx, [...head, target, ...later]), ...waiting],
    nextCursor: more && head[0] ? head[0].ord : null,
    asOf: cursor,
  };
}

export function messageVersions(ctx: EngineCtx, messageId: string): MessageEntity[] {
  const row = requireMessage(ctx.db, messageId);
  const root = row.version_of ?? row.id;
  const rows = ctx.db.conn
    .prepare('select * from messages where id = ? or version_of = ? order by ord limit 50')
    .all(root, root) as MessageRow[];
  return toMessages(ctx, rows);
}
