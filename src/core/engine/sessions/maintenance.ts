import type { Principal } from '@koda/contracts/principal';
import { KodaError } from '../../kernel';
import type { WriteTx } from '../../db';
import { READ_PAGE } from '../log/log';
import { closeChain } from '../mirror/open';
import { refreshConversation } from '../messages/conversation-projection';
import { PROJECTION_NAME, PROJECTION_VERSION, projectEvent } from '../messages/projector';
import type { EngineCtx } from '../runs/context';
import { NON_TERMINAL_SQL } from '../runs/rows';
import { activeSession, openSession } from './sessions';

/**
 * `sessions.clear` (§5.6: a new `empty` session, nothing deleted; busy while a run of the session
 * is non-terminal) and `sessions.rebuildProjection` (§5.9: delete the session's projection rows and
 * replay its log through the upcasters and the projector; criterion 15).
 */

export function isIdle(tx: Pick<WriteTx, 'conn'>, sessionId: string): boolean {
  const busy = tx.conn
    .prepare(`select 1 from runs where session_id = ? and status in ${NON_TERMINAL_SQL} limit 1`)
    .get(sessionId);
  return busy === undefined;
}

export function requireIdle(tx: Pick<WriteTx, 'conn'>, sessionId: string): void {
  if (!isIdle(tx, sessionId)) throw new KodaError('conversation.busy');
}

export function requireConversation(tx: Pick<WriteTx, 'conn'>, id: string) {
  const row = tx.conn
    .prepare(
      'select id, origin, worktree_id from conversations where id = ? and deleted_at is null',
    )
    .get(id) as { id: string; origin: string; worktree_id: string | null } | undefined;
  if (!row) throw new KodaError('conversation.not_found', { params: { id } });
  return row;
}

export function clearSession(ctx: EngineCtx, conversationId: string, principal: Principal) {
  return ctx.db.write((tx) => {
    if (requireConversation(tx, conversationId).origin === 'import')
      throw new KodaError('conversation.read_only');
    const current = activeSession(tx, conversationId);
    if (current && ctx.compactions?.busy(current.id)) throw new KodaError('conversation.busy');
    if (current) requireIdle(tx, current.id);
    if (current) closeChain(ctx, tx, current.id);
    const sessionId = openSession(ctx, tx, {
      conversationId,
      reason: 'clear',
      seed: 'empty',
      principal,
    });
    return { value: { sessionId }, changeSeq: ctx.touch(tx, conversationId) };
  });
}

function rebuildOne(ctx: EngineCtx, tx: WriteTx, sessionId: string, conversationId: string): void {
  // Attachment rows hold file metadata outside the log. Deleting their message would
  // cascade to them, so retain the bindings until we can check the new projection.
  tx.conn.exec('create temp table replay_files as select * from message_attachments where 0');
  const held = tx.conn
    .prepare(
      `insert into temp.replay_files select a.* from message_attachments a
    join messages m on a.message_id=m.id where m.session_id=?`,
    )
    .run(sessionId).changes;
  tx.conn.exec('create temp table replay_blobs as select * from mirror_blobs where 0');
  tx.conn
    .prepare(
      `insert into temp.replay_blobs select b.* from mirror_blobs b
         join messages m on b.message_id = m.id where m.session_id = ?`,
    )
    .run(sessionId);
  tx.conn.prepare('delete from messages where session_id = ?').run(sessionId);
  let after = 0;
  for (;;) {
    const events = ctx.log.readAll(sessionId, after, READ_PAGE);
    for (const event of events) projectEvent(tx, event, conversationId, () => {});
    const last = events.at(-1);
    if (!last || events.length < READ_PAGE) break;
    after = last.seq;
  }
  const restored = tx.conn
    .prepare(
      `insert into message_attachments select a.* from temp.replay_files a
    join messages m on m.id=a.message_id where m.session_id=? and m.status!='deleted'`,
    )
    .run(sessionId);
  tx.conn.exec('drop table temp.replay_files');
  tx.conn.exec(
    `insert into mirror_blobs select b.* from temp.replay_blobs b
       join messages m on m.id = b.message_id where m.status != 'deleted'`,
  );
  tx.conn.exec('drop table temp.replay_blobs');
  if (restored.changes !== held)
    throw new KodaError('db.corrupt', { detail: 'missing attachment owner after replay' });
}

/** Rebuilds one session, or every session (oldest first); returns the sessions rebuilt. */
export function rebuildProjection(ctx: EngineCtx, sessionId?: string) {
  return ctx.db.write((tx) => {
    const sessions = (
      sessionId
        ? tx.conn.prepare('select id, conversation_id from sessions where id = ?').all(sessionId)
        : tx.conn
            .prepare('select id, conversation_id from sessions order by created_at, rowid')
            .all()
    ) as { id: string; conversation_id: string }[];
    if (sessionId && sessions.length === 0) {
      throw new KodaError('session.not_found', { params: { id: sessionId } });
    }
    const conversations = new Set<string>();
    for (const session of sessions) {
      rebuildOne(ctx, tx, session.id, session.conversation_id);
      conversations.add(session.conversation_id);
    }
    for (const id of conversations) {
      refreshConversation(tx, id);
      ctx.touch(tx, id);
    }
    tx.conn
      .prepare(
        `insert into projections (name, version, updated_at) values (?, ?, ?)
         on conflict (name) do update set version = excluded.version, updated_at = excluded.updated_at`,
      )
      .run(PROJECTION_NAME, PROJECTION_VERSION, ctx.clock.now());
    return { value: { rebuilt: sessions.length }, changeSeq: ctx.feed.head() };
  });
}
