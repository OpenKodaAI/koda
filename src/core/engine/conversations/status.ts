import type { Conversation } from '@koda/contracts/entities/conversation';
import type { Principal } from '@koda/contracts/principal';
import { invalidateProject } from '../project-activity';
import { KodaError } from '../../kernel';
import type { CommandResult } from '../../db';
import type { StatusInput } from '../ports';
import type { ConversationsContext } from './context';
import { toConversation, type ConversationRow } from './rows';
import { applyChange, type Column, type Value } from './update';

/**
 * The conversation status machine (L06 §4.3) and its tombstone (§5.9). Finish and archive need no
 * non-terminal run (`conversation.busy`, `force` stops them): M1 has no runs, so both always
 * proceed. A transition the table does not list leaves the conversation unchanged and returns it
 * (finishing a finished one, archiving an archived one, reopening an active one, finishing an
 * archived one); L06 has no error code for those.
 */

/** Tombstones are hard-deleted this long after `delete` (L06 §2.1, §5.9). */
export const PURGE_AFTER_MS = 30 * 24 * 60 * 60 * 1000;
export const PURGE_JOB_KIND = 'conversations.purge';

type Target = 'active' | 'finished' | 'archived';

const BUSY_SQL = `select 1 from runs where conversation_id = ? and status in
  ('queued', 'running', 'waiting_approval', 'waiting_input', 'paused', 'held', 'interrupted') limit 1`;

/**
 * L06 §3.2: finish, archive and delete need no non-terminal run (`conversation.busy`); with
 * `force`, finish and archive stop the conversation's runs first.
 */
function assertIdle(
  ctx: ConversationsContext,
  id: string,
  principal: Principal,
  force: boolean,
): void {
  if (ctx.runs.port?.maintaining(id)) throw new KodaError('conversation.busy', { params: { id } });
  if (ctx.db.conn.prepare(BUSY_SQL).get(id) === undefined) return;
  if (force && ctx.runs.port) {
    ctx.runs.port.stopAll(id, principal);
    return;
  }
  throw new KodaError('conversation.busy', { params: { id } });
}

function transition(
  ctx: ConversationsContext,
  input: StatusInput,
  principal: Principal,
  allowed: (row: ConversationRow) => boolean,
  to: Target,
): CommandResult<Conversation> {
  if (to !== 'active' && allowed(ctx.require(input.id))) {
    assertIdle(ctx, input.id, principal, input.force === true);
  }
  return ctx.db.write((tx) => {
    const row = ctx.require(input.id);
    if (!allowed(row)) return { value: toConversation(row), changeSeq: ctx.feed.head() };
    const now = ctx.clock.now();
    const set = new Map<Column, Value>([
      ['status', to],
      ['updated_at', now],
      ['finished_at', to === 'finished' ? now : to === 'active' ? null : row.finished_at],
      ['archived_at', to === 'archived' ? now : null],
    ]);
    const next = applyChange(ctx, tx, row, set, ['archived']);
    if (to === 'archived') ctx.record(tx, 'conversation.archived', row, principal);
    return { value: toConversation(next.row), changeSeq: next.changeSeq };
  });
}

/** `finish`: kind `session` or origin `fork`/`worker`; a dm fails `conversation.kind_unsupported`. */
export function finish(ctx: ConversationsContext, input: StatusInput, principal: Principal) {
  const row = ctx.require(input.id);
  const finishable = row.kind === 'session' || row.origin === 'fork' || row.origin === 'worker';
  if (!finishable) {
    throw new KodaError('conversation.kind_unsupported', { params: { kind: row.kind } });
  }
  return transition(ctx, input, principal, (r) => r.status === 'active', 'finished');
}

export function archive(ctx: ConversationsContext, input: StatusInput, principal: Principal) {
  return transition(ctx, input, principal, (r) => r.status !== 'archived', 'archived');
}

export function reopen(ctx: ConversationsContext, input: StatusInput, principal: Principal) {
  if (ctx.require(input.id).origin === 'import') throw new KodaError('conversation.read_only');
  return transition(ctx, input, principal, (r) => r.status !== 'active', 'active');
}

/**
 * `conversations.delete` (local-only): tombstones the row (`deleted_at`), records
 * `conversation.deleted`, appends a `delete` feed row (search drops its document from it, L25
 * §2.1) and queues the purge job for 30 days later.
 */
export function remove(
  ctx: ConversationsContext,
  id: string,
  principal: Principal,
): CommandResult<{ ok: true }> {
  ctx.require(id);
  assertIdle(ctx, id, principal, false);
  return ctx.db.write((tx) => {
    const row = ctx.require(id);
    const now = ctx.clock.now();
    tx.conn
      .prepare('update conversations set deleted_at = ?, rev = rev + 1 where id = ?')
      .run(now, id);
    ctx.record(tx, 'conversation.deleted', row, principal);
    if (row.worktree_id) invalidateProject(ctx.feed, tx, id);
    ctx.jobs.enqueue(tx, {
      kind: PURGE_JOB_KIND,
      runAt: now + PURGE_AFTER_MS,
      dedupKey: `${PURGE_JOB_KIND}:${id}`,
      payload: { conversationId: id },
    });
    return { value: { ok: true as const }, changeSeq: ctx.touch(tx, id, 'delete') };
  });
}

/**
 * L10 §5.4 step 6: deletes (tombstones) every DM of an agent that is being deleted. In M1 a DM's
 * only member is its lead (`conversation_members` is M7), so every live DM led by the agent goes;
 * each is purged after the retention like a `conversations.delete`. Returns how many.
 */
export function deleteDms(
  ctx: ConversationsContext,
  agentId: string,
  principal: Principal,
): number {
  const ids = ctx.db.conn
    .prepare(
      "select id from conversations where kind = 'dm' and lead_agent_id = ? and deleted_at is null",
    )
    .pluck()
    .all(agentId) as string[];
  for (const id of ids) remove(ctx, id, principal);
  return ids.length;
}

/**
 * Hard-deletes tombstones older than 30 days (L06 §5.9). Forks keep their own copy; their
 * `parent_conversation_id` becomes null by the foreign key. Sessions, runs and messages join the
 * purge in M3. With `conversationId`, only that tombstone is considered (the job's payload).
 */
export function purgeExpired(ctx: ConversationsContext, conversationId?: string): number {
  const cutoff = ctx.clock.now() - PURGE_AFTER_MS;
  return ctx.db.write((tx) => {
    if (ctx.runs.port?.purge) {
      const rows = tx.conn
        .prepare('select id from conversations where deleted_at<=? and (? is null or id=?)')
        .pluck()
        .all(cutoff, conversationId ?? null, conversationId ?? null) as string[];
      for (const id of rows) ctx.runs.port.purge(tx, id);
    }
    const result =
      conversationId === undefined
        ? tx.conn
            .prepare('delete from conversations where deleted_at is not null and deleted_at <= ?')
            .run(cutoff)
        : tx.conn
            .prepare(
              'delete from conversations where id = ? and deleted_at is not null and deleted_at <= ?',
            )
            .run(conversationId, cutoff);
    return result.changes;
  });
}
