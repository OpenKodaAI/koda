import type { WriteTx } from '../../db';
import type { EngineCtx } from '../runs/context';

/** What goes with the rows of a session, or of a whole conversation, before they do. */
function release(ctx: EngineCtx, tx: WriteTx, conversationId: string, only: string | null) {
  ctx.compactions?.purge(tx, conversationId, only);
  ctx.cli?.purge(tx, conversationId, only);
  const messages = tx.conn
    .prepare('select id from messages where conversation_id = ? and (? is null or session_id = ?)')
    .pluck()
    .all(conversationId, only, only) as string[];
  for (const id of messages) ctx.attachments?.release?.(tx, id);
}

/**
 * The desktop has a session and let it go: its rows leave this host (L24b §5.23). A conversation
 * goes with its last one, because what remains of it is only the history that the desktop sent.
 */
export function forgetSession(ctx: EngineCtx, tx: WriteTx, sessionId: string): void {
  const conversationId = tx.conn
    .prepare('select conversation_id from sessions where id = ?')
    .pluck()
    .get(sessionId) as string | undefined;
  if (conversationId === undefined) return;
  release(ctx, tx, conversationId, sessionId);
  tx.conn.prepare('delete from sessions where id = ?').run(sessionId);
  const used = tx.conn
    .prepare(
      `select 1 from link_sessions l join sessions s on s.id = l.session_id
        where s.conversation_id = @id
       union all select 1 from automations where run_conversation_id = @id limit 1`,
    )
    .get({ id: conversationId });
  if (used) return;
  release(ctx, tx, conversationId, null);
  tx.conn.prepare('delete from conversations where id = ?').run(conversationId);
}
