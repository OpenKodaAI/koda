import type { Principal } from '@koda/contracts/principal';
import { KodaError } from '../../kernel';
import type { Db, WriteTx } from '../../db';
import { planRestore, reviewRestore } from '../checkpoints/store';
import { requireMessage, type MessageRow } from '../messages/rows';
import { rewindOnHost } from '../mirror/rewind';
import type { EngineCtx } from '../runs/context';
import { requireConversation, requireIdle } from './maintenance';
import { activeSession, openSession, readSession } from './sessions';

/**
 * `sessions.rewind` (L06 §5.6, §5.13). The target is a user message of the current branch in the
 * active session or in an ancestor of its `inherit` chain (else `rewind.invalid_point`, criterion
 * 71). The active session closes and an `inherit` session opens under the session holding the
 * target, `parent_seq` just before it; the messages from the target on are marked `rewound` with a
 * `messages.rewound` event in each session that holds some (so a per-session rebuild reproduces
 * them). With `files: 'restore'` the preimages of the target run and every later run are written
 * back first; a path changed since fails `rewind.conflict` unless `force`.
 */

export interface RewindInput {
  conversationId: string;
  toMessageId: string;
  files: 'restore' | 'keep';
  force?: boolean | undefined;
  expectedConflictDigest?: string | undefined;
}

/** The active session and its `inherit` ancestors, newest first. */
export function inheritChain(db: Pick<Db, 'conn'>, conversationId: string): string[] {
  const out: string[] = [];
  let session = activeSession(db, conversationId);
  while (session && !out.includes(session.id)) {
    out.push(session.id);
    session =
      session.seed === 'inherit' && session.parent_session_id
        ? readSession(db, session.parent_session_id)
        : undefined;
  }
  return out;
}

export function validateRewind(
  db: Pick<Db, 'conn'>,
  input: RewindInput,
): { target: MessageRow; chain: string[] } {
  const target = requireMessage(db, input.toMessageId);
  const chain = inheritChain(db, input.conversationId);
  if (
    target.conversation_id !== input.conversationId ||
    target.author_kind !== 'user' ||
    target.branch !== 'current' ||
    target.status === 'deleted' ||
    !chain.includes(target.session_id)
  ) {
    throw new KodaError('rewind.invalid_point', { params: { messageId: input.toMessageId } });
  }
  return { target, chain };
}

/**
 * The target run and every later run of the chain, oldest first: runs whose input message comes
 * at or after the target in the conversation's `ord` (times can tie within a millisecond).
 */
function laterRuns(db: Pick<Db, 'conn'>, chain: string[], target: MessageRow): string[] {
  return db.conn
    .prepare(
      `select r.id from runs r join messages m on m.id = r.input_message_id
        where r.session_id in (select value from json_each(?)) and m.ord >= ?
        order by m.ord, r.queue_ord`,
    )
    .pluck()
    .all(JSON.stringify(chain), target.ord) as string[];
}

/** The last event of its session before the message. */
export function seqBefore(tx: Pick<WriteTx, 'conn'>, target: MessageRow): number {
  const created = tx.conn
    .prepare(
      `select seq from session_events
        where session_id = ? and message_id = ? and type = 'message.created'`,
    )
    .pluck()
    .get(target.session_id, target.id) as number | undefined;
  return Math.max(0, (created ?? 1) - 1);
}

/** Folds what the session holds from the target on. */
export function markRewound(
  ctx: EngineCtx,
  tx: WriteTx,
  sessionId: string,
  target: MessageRow,
  principal: Principal,
) {
  const affected = tx.conn
    .prepare(
      `select 1 from messages where session_id = ? and ord >= ? and branch = 'current' limit 1`,
    )
    .get(sessionId, target.ord);
  if (!affected) return;
  ctx.log.append(tx, sessionId, {
    type: 'messages.rewound',
    principal,
    payload: { fromOrd: target.ord },
  });
}

/** The rewind's writes in the caller's transaction (re-validated there; `files` is not read). */
export function commitRewind(
  ctx: EngineCtx,
  tx: WriteTx,
  input: RewindInput,
  principal: Principal,
) {
  const { target, chain } = validateRewind(tx, input);
  const active = chain[0];
  if (active) requireIdle(tx, active);
  for (const sessionId of chain) markRewound(ctx, tx, sessionId, target, principal);
  const sessionId = openSession(ctx, tx, {
    conversationId: input.conversationId,
    reason: 'rewind',
    seed: 'inherit',
    principal,
    parentSessionId: target.session_id,
    parentSeq: seqBefore(tx, target),
    ...(active ? { taintFrom: active } : {}),
  });
  return { sessionId, composerText: target.text, changeSeq: ctx.touch(tx, input.conversationId) };
}

export async function rewind(ctx: EngineCtx, input: RewindInput, principal: Principal) {
  const conv = requireConversation(ctx.db, input.conversationId);
  if (conv.origin === 'import') throw new KodaError('conversation.read_only');
  const there = rewindOnHost(ctx, input, principal);
  if (there) return there;
  const { target, chain } = validateRewind(ctx.db, input);
  // Busy is checked again in the commit; checking it first keeps a refused rewind from touching
  // any file. From here until the commit (or a failure) the conversation is under maintenance:
  // a send or an enqueue is refused `conversation.busy`, so no run can write the files being
  // restored or make the commit refuse after they were (adv-m3 engine #9).
  const active = chain[0];
  if (active) requireIdle(ctx.db, active);
  if (ctx.maintenance.has(input.conversationId)) throw new KodaError('conversation.busy');
  ctx.maintenance.add(input.conversationId);
  try {
    if (input.files === 'restore' && conv.worktree_id) {
      if (!ctx.git)
        throw new KodaError('rewind.no_checkpoint', { params: { messageId: target.id } });
      const runs = laterRuns(ctx.db, chain, target);
      // A folder without Git has what the file tools kept, as a conversation without a project has.
      if (!ctx.git.holds(conv.worktree_id, runs) && keptByTools(ctx.db, runs))
        return await ctx.git.alone(conv.worktree_id, () =>
          restoreAndCommit(ctx, input, principal, target, chain),
        );
      return await ctx.git.restore(conv.worktree_id, runs, input, (paths, skipped) =>
        committed(ctx, input, principal, paths, skipped),
      );
    }
    return await restoreAndCommit(ctx, input, principal, target, chain);
  } finally {
    ctx.maintenance.delete(input.conversationId);
  }
}

const keptByTools = (db: Pick<Db, 'conn'>, runs: string[]) =>
  db.conn
    .prepare(
      `select 1 from checkpoints where kind = 'preimage' and status = 'ok'
         and run_id in (select value from json_each(?)) limit 1`,
    )
    .get(JSON.stringify(runs)) !== undefined;

async function restoreAndCommit(
  ctx: EngineCtx,
  input: RewindInput,
  principal: Principal,
  target: MessageRow,
  chain: string[],
) {
  let restoredPaths: string[] = [];
  if (input.files === 'restore') {
    const runs = laterRuns(ctx.db, chain, target);
    const checkpointed = ctx.db.conn
      .prepare(
        "select 1 from checkpoints where run_id in (select value from json_each(?)) and status = 'ok'",
      )
      .get(JSON.stringify(runs));
    // §5.13 step 2: the target run's checkpoint was skipped (budget), so it cannot be restored.
    const skipped = ctx.db.conn
      .prepare(
        `select 1 from checkpoints c join runs r on r.id = c.run_id
          where r.input_message_id = ? and c.status = 'skipped' limit 1`,
      )
      .get(target.id);
    const host = ctx.db.conn
      .prepare('select host_id from sessions where id = ?')
      .pluck()
      .get(target.session_id) as string | null;
    const files = host === null ? ctx.rewindFiles : ctx.hostFiles?.(host);
    if (!checkpointed || skipped || !files) {
      throw new KodaError('rewind.no_checkpoint', { params: { messageId: target.id } });
    }
    const plan = planRestore(ctx.db, runs);
    const current = await reviewRestore(files, plan, input);
    for (const item of plan) {
      await files.restore(item.path, item.blobId, item.mode, current.get(item.path) ?? null);
    }
    restoredPaths = plan.map((item) => item.path);
  }
  return committed(ctx, input, principal, restoredPaths, []);
}

function committed(
  ctx: EngineCtx,
  input: RewindInput,
  principal: Principal,
  restoredPaths: string[],
  skippedPaths: string[],
) {
  const done = ctx.db.write((tx) => commitRewind(ctx, tx, input, principal));
  return {
    value: {
      sessionId: done.sessionId,
      restoredPaths,
      skippedPaths,
      composerText: done.composerText,
    },
    changeSeq: done.changeSeq,
  };
}
