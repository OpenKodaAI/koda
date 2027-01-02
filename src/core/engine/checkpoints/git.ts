import { isDeepStrictEqual } from 'node:util';
import type { ProjectAccess, SessionCheckout } from '../../code';
import { isKodaError, KodaError } from '../../kernel';
import type { EngineCtx } from '../runs/context';
import { countSlots, writerOf } from '../scheduler/slots';
import type { RewindInput } from '../sessions/rewind';
import { gitStore, type GitRun } from './git-store';

type Checkout = Pick<
  ProjectAccess,
  | 'authorizeSession'
  | 'sessionTarget'
  | 'createCheckpoint'
  | 'forkCheckpoint'
  | 'changedPaths'
  | 'restoreCheckpoint'
  | 'withWriter'
>;

export interface RunGitSessions {
  begin(runId: string, signal: AbortSignal): Promise<void> | undefined;
  leave(runId: string): void;
  network(
    runId: string,
  ): Pick<SessionCheckout, 'repoId' | 'worktreeId' | 'remoteHosts'> | undefined;
  finish(runId: string): void;
  busy(worktreeId: string): boolean;
  /** The files of the run that ended last are put aside. */
  settled(worktreeId: string): Promise<void>;
  drain(): Promise<void>;
  restore<T>(
    worktreeId: string,
    runs: string[],
    input: RewindInput,
    commit: (paths: string[], skipped: string[]) => T,
  ): Promise<T>;
  /** Whether a checkpoint of Git holds the files of one of these runs. */
  holds(worktreeId: string, runs: string[]): boolean;
  /** Nobody else writes in the checkout until the task is done. `conversation.busy` when one does. */
  alone<T>(worktreeId: string, task: () => Promise<T>): Promise<T>;
  /** Without Git there is nothing to copy, so the new conversation works in the same folder. */
  fork<T>(worktreeId: string, messageId: string, create: (newTree: string) => T): Promise<T>;
}

interface Pending {
  done: Promise<void>;
  release: () => void;
}

function pending(): Pending {
  let release!: () => void;
  const done = new Promise<void>((r) => {
    release = r;
  });
  return { done, release };
}

export function createGitSessions(ctx: EngineCtx, projects: () => Checkout): RunGitSessions {
  const store = gitStore(ctx);
  const active = new Map<string, Pending>();
  const grants = new Map<string, SessionCheckout>();
  const finishing = new Map<string, Promise<void>>();
  const restoring = new Set<string>();
  const busy = (tree: string) => finishing.has(tree) || restoring.has(tree);

  async function capture(run: GitRun, label: 'run-start' | 'run-end', signal?: AbortSignal) {
    try {
      return await projects().createCheckpoint(run.worktreeId, {
        sessionId: run.sessionId,
        label,
        ...(signal ? { signal } : {}),
      });
    } catch (e) {
      if (isKodaError(e) && e.code === 'code.checkpoint_timeout') return null;
      throw e;
    }
  }

  function begin(runId: string, signal: AbortSignal) {
    const run = store.resolve(runId);
    if (!run) return undefined;
    if (run.mode !== 'plan') {
      if (busy(run.worktreeId)) throw new KodaError('conversation.busy');
      active.set(runId, pending());
    }
    return prepare(run, signal);
  }

  async function prepare(run: GitRun, signal: AbortSignal) {
    const grant = await projects().authorizeSession(run.worktreeId, signal);
    signal.throwIfAborted();
    // A project without Git has no snapshot. The file tools keep what they change (L06 §5.13).
    const starts = grant.git && run.mode !== 'plan' && !store.beganWithoutGit(run);
    if (starts && !store.resumed(run)) {
      const snapshot = await capture(run, 'run-start', signal);
      signal.throwIfAborted();
      if (!grant.valid()) throw new KodaError('code.untrusted');
      store.start(run, snapshot);
    }
    grants.set(run.id, grant);
  }

  function leave(runId: string) {
    active.get(runId)?.release();
    active.delete(runId);
    grants.delete(runId);
  }

  async function seal(run: GitRun) {
    await active.get(run.id)?.done;
    if (!ctx.db.conn.open || !store.current(run)) return;
    const snapshot = await capture(run, 'run-end').catch((error: unknown) => {
      ctx.logger?.warn('git checkpoint unavailable', {
        runId: run.id,
        code: isKodaError(error) ? error.code : 'core.internal',
      });
      return null;
    });
    if (ctx.db.conn.open) store.finish(run, snapshot);
  }

  function finish(runId: string) {
    const run = store.resolve(runId);
    if (!run || run.mode === 'plan') return;
    if (!active.has(run.id)) {
      const previous = store.current(run);
      if (!previous || previous.end_tree_sha || previous.pruned_at !== null) return;
    }
    const tree = run.worktreeId;
    if (finishing.has(tree)) return;
    const task = projects()
      .withWriter(tree, () => seal(run))
      .catch((error: unknown) => {
        ctx.logger?.warn('could not persist checkpoint', {
          runId,
          code: isKodaError(error) ? error.code : 'core.internal',
        });
      })
      .finally(() => {
        finishing.delete(tree);
        if (ctx.db.conn.open) ctx.poke();
      });
    finishing.set(tree, task);
  }

  function restore<T>(
    tree: string,
    runs: string[],
    input: RewindInput,
    commit: (paths: string[], skipped: string[]) => T,
  ) {
    return alone(tree, async () => {
      const p = projects();
      const { ref, from, to, skipped } = store.restoreRange(tree, runs, input.toMessageId);
      const paths = await p.changedPaths(tree, from, to);
      const restored = await p.restoreCheckpoint(tree, ref, {
        paths,
        endTreeSha: to,
        force: input.force === true,
        ...(input.expectedConflictDigest !== undefined
          ? { expectedConflictDigest: input.expectedConflictDigest }
          : {}),
      });
      return commit(restored, skipped);
    });
  }

  async function alone<T>(tree: string, task: () => Promise<T>) {
    await finishing.get(tree);
    const slots = countSlots(ctx.db);
    if (slots.places(tree).some(busy) || writerOf(slots, tree))
      throw new KodaError('conversation.busy');
    restoring.add(tree);
    try {
      return await projects().withWriter(tree, task);
    } finally {
      restoring.delete(tree);
      if (ctx.db.conn.open) ctx.poke();
    }
  }

  async function fork<T>(tree: string, messageId: string, create: (newTree: string) => T) {
    await finishing.get(tree);
    const p = projects();
    if (!p.sessionTarget(tree).git) return create(tree);
    const point = store.forkSource(tree, messageId);
    const invalid = () => new KodaError('fork.invalid_point', { params: { messageId } });
    function checkout(id: string) {
      const target = p.sessionTarget(id);
      if (
        target.worktreeId !== id ||
        target.repoId !== point.repoId ||
        target.hostId !== point.hostId
      )
        throw invalid();
      return target;
    }
    const original = checkout(tree);
    function recheck() {
      if (
        !isDeepStrictEqual(point, store.forkSource(tree, messageId)) ||
        !isDeepStrictEqual(original, checkout(tree))
      )
        throw invalid();
    }
    let { ref } = point;
    if (point.syncState !== null) {
      // The host keeps the places of its own runs. The files as they are now are no answer.
      ref = (await ctx.hosts?.checkpoint(point.sessionId, messageId)) ?? null;
      if (!ref) throw invalid();
      recheck();
    } else if (!ref) {
      ref = (await p.createCheckpoint(tree, { sessionId: point.sessionId, label: 'run-end' })).ref;
      recheck();
    }
    const copy = await p.forkCheckpoint(tree, ref, new AbortController().signal);
    recheck();
    if (copy.id === tree || copy.repoId !== point.repoId) throw invalid();
    checkout(copy.id);
    return create(copy.id);
  }

  return {
    begin,
    leave,
    finish,
    busy,
    settled: async (tree) => finishing.get(tree),
    network(id) {
      const grant = grants.get(id);
      if (!grant?.valid()) return;
      const { worktreeId, repoId, remoteHosts } = grant;
      return { worktreeId, repoId, remoteHosts };
    },
    restore,
    holds: store.holds,
    alone,
    fork,
    async drain() {
      await Promise.all(finishing.values());
    },
  };
}
