import type { Stats } from 'node:fs';
import { mkdir, rename, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { isId } from '@koda/contracts/ids';
import { KodaError } from '../kernel';
import type { SpaceReservation } from '../storage';
import type { GitRead } from '../knowledge';
import type { KnowledgeGitDeps } from './ports';
import { invalid } from './policy';
import { directory, repos, statOrNull, walkPrivate } from './private-paths';

interface Roots {
  agentId: string;
  cache: string;
  home: string;
}

function reservation(d: KnowledgeGitDeps, id: string) {
  const held: SpaceReservation[] = [];
  let bytes = 0;
  function grow(n: number) {
    if (n < 0 || !Number.isSafeInteger(bytes + n)) throw invalid();
    const agent = d.quota.reserve(id, n);
    try {
      const workspace = d.quota.reserveWorkspace(n, 'artifact');
      held.push(agent, workspace);
      bytes += n;
    } catch (error) {
      agent.release();
      throw error;
    }
  }
  return {
    grow,
    measured(actual: number) {
      if (actual > bytes) grow(actual - bytes);
    },
    release() {
      for (const r of held) r.release();
    },
  };
}

function charge(d: KnowledgeGitDeps, agentId: string, delta: number) {
  if (delta) d.db.write((tx) => d.quota.applyDelta(tx, agentId, { cache: delta }));
}

async function replace(d: KnowledgeGitDeps, roots: Roots, identity: Stats, signal: AbortSignal) {
  const { cache, home, agentId } = roots;
  await directory(home, identity);
  const source = join(home, 'repo');
  const previous = join(home, 'previous');
  const fresh = await directory(source);
  const size = await walkPrivate(source, fresh);
  const prior = await statOrNull(cache);
  const oldSize = prior ? await walkPrivate(cache, prior) : 0;
  if (prior) {
    await directory(cache, prior);
    await rename(cache, previous);
  }
  let moved = false;
  try {
    await directory(source, fresh);
    signal.throwIfAborted();
    await rename(source, cache);
    moved = true;
    signal.throwIfAborted();
    charge(d, agentId, size - oldSize);
  } catch (error) {
    if (moved) await rename(cache, source);
    if (prior) await rename(previous, cache);
    throw error;
  }
}

async function stage(d: KnowledgeGitDeps, roots: Roots, signal: AbortSignal, unlock: () => void) {
  const { agentId, home } = roots;
  await d.quota.ensureMeasured(agentId);
  const budget = reservation(d, agentId);
  let identity: Stats | undefined;
  let closed = false;
  async function close() {
    if (closed) return;
    closed = true;
    try {
      if (identity) await walkPrivate(home, identity, 'remove');
    } finally {
      budget.release();
      unlock();
    }
  }
  try {
    signal.throwIfAborted();
    budget.grow(0);
    await mkdir(home, { mode: 0o700 });
    identity = await directory(home);
    await mkdir(join(home, 'hooks'), { mode: 0o700 });
    await writeFile(join(home, 'empty'), '', { mode: 0o600, flag: 'wx' });
  } catch (error) {
    await close();
    throw error;
  }
  const original = identity;
  async function measure(mode?: 'sample') {
    signal.throwIfAborted();
    budget.measured(await walkPrivate(home, original, mode));
  }
  return {
    ...roots,
    close,
    measure,
    reserve: budget.grow,
    async publish() {
      await measure();
      await replace(d, roots, original, signal);
    },
  };
}

export type Lease = Awaited<ReturnType<typeof stage>>;

export function repositoryCache(d: KnowledgeGitDeps) {
  const open = new Map<string, Roots>();
  function lock(agentId: string, itemId: string) {
    if (!isId('agt', agentId) || !isId('kno', itemId)) throw invalid();
    const cache = join(d.cacheRoot, 'agents', agentId, 'repos', itemId);
    if (open.has(cache)) throw new KodaError('knowledge.busy');
    const stamp = d.ids.next('kno');
    if (!isId('kno', stamp)) throw invalid();
    const home = cache + '.' + stamp;
    const roots = { agentId, cache, home };
    open.set(cache, roots);
    return {
      roots,
      unlock() {
        if (open.get(cache) === roots) open.delete(cache);
      },
    };
  }
  return {
    pathsHeldOpen(id: string) {
      return [...open.values()].flatMap((row) => (row.agentId === id ? [row.cache, row.home] : []));
    },
    async open({ agentId, itemId, signal }: GitRead) {
      const { roots, unlock } = lock(agentId, itemId);
      try {
        await repos(d.cacheRoot, agentId, true);
        return await stage(d, roots, signal, unlock);
      } catch (error) {
        unlock();
        throw error;
      }
    },
    async remove(agentId: string, itemId: string) {
      const { roots, unlock } = lock(agentId, itemId);
      try {
        if (!(await repos(d.cacheRoot, agentId, false))) return;
        const stat = await statOrNull(roots.cache);
        if (!stat) return;
        const bytes = await walkPrivate(roots.cache, stat, 'remove');
        try {
          charge(d, agentId, -bytes);
        } catch (error) {
          // The queued knowledge.delete may outlive the agent and its accounting row.
          if (!(error instanceof KodaError && error.code === 'agent.not_found')) throw error;
        }
      } finally {
        unlock();
      }
    },
  };
}
