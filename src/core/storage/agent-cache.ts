import {
  closeSync,
  constants,
  fstatSync,
  lstatSync,
  openSync,
  readdirSync,
  realpathSync,
  rmdirSync,
  unlinkSync,
  type Stats,
} from 'node:fs';
import { join, relative, resolve, sep } from 'node:path';
import { isId } from '@koda/contracts/ids';
import type { Db } from '../db';
import { KodaError, type Clock } from '../kernel';
import { cacheShare, type AgentLedger } from './agent-quota';
import type { StorageLayout } from './layout';

interface Deps {
  db: Db;
  clock: Clock;
  quota: AgentLedger;
  layout: StorageLayout;
  pathsHeldOpen(agentId: string): readonly string[];
}

function key(path: string) {
  const absolute = resolve(path);
  return process.platform === 'linux' ? absolute : absolute.normalize('NFC').toLowerCase();
}

function exact(path: string) {
  if (relative(path, realpathSync.native(path)) !== '')
    throw new KodaError('storage.dir_unavailable');
}

interface File {
  path: string;
  stat: Stats;
}

function inventory(root: string) {
  const files: File[] = [];
  const dirs: string[] = [];
  const pending = [root];
  for (let path = pending.pop(); path; path = pending.pop()) {
    const stat = lstatSync(path, { throwIfNoEntry: false });
    if (!stat) continue;
    if (stat.isFile()) files.push({ path, stat });
    if (!stat.isDirectory()) {
      if (path === root) throw new KodaError('storage.dir_unavailable');
      continue;
    }
    exact(path);
    dirs.push(path);
    for (const name of readdirSync(path)) pending.push(join(path, name));
  }
  return { files, dirs };
}

function matches(current: Stats, recorded: Stats) {
  return (
    current.isFile() &&
    current.nlink === 1 &&
    current.dev === recorded.dev &&
    current.ino === recorded.ino &&
    current.size === recorded.size &&
    current.ctimeMs === recorded.ctimeMs
  );
}

/** Recheck both the final handle and the path immediately before unlink. */
function remove({ path, stat }: File) {
  if (stat.nlink !== 1) return 0;
  exact(path);
  const fd = openSync(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  try {
    if (!matches(fstatSync(fd), stat)) return 0;
    exact(path);
    if (!matches(lstatSync(path), stat)) return 0;
    unlinkSync(path);
    return stat.size;
  } finally {
    closeSync(fd);
  }
}

function held(path: string, open: readonly string[]) {
  const normalized = key(path);
  return open.some((item) => normalized === item || normalized.startsWith(item + sep));
}

interface Eviction {
  measured: number;
  goal: number;
}
function clear(root: string, paths: readonly string[], target: Eviction | null) {
  const open = paths.map(key);
  const { files, dirs } = inventory(root);
  const ordered = files.sort(
    (a, b) => a.stat.atimeMs - b.stat.atimeMs || a.path.localeCompare(b.path),
  );
  // Shell rings are charged but owned by the job. Reclaim only the files this cache owns.
  let remaining = Math.max(
    target?.measured ?? 0,
    files.reduce((n, file) => n + file.stat.size, 0),
  );
  let freed = 0;
  for (const file of ordered) {
    if (target !== null && remaining <= target.goal) break;
    if (held(file.path, open)) continue;
    const bytes = remove(file);
    remaining -= bytes;
    freed += bytes;
  }
  for (const dir of dirs.reverse()) {
    if (dir === root || held(dir, open)) continue;
    exact(dir);
    if (!readdirSync(dir).length) rmdirSync(dir);
  }
  return freed;
}

export function createAgentCache({ db, clock, quota, layout, pathsHeldOpen }: Deps) {
  function trim(id: string, target: Eviction | null) {
    if (!isId('agt', id)) throw new KodaError('agent.not_found');
    quota.read(id);
    let freed: number;
    try {
      const root = join(realpathSync.native(layout.root), 'cache', 'agents', id);
      freed = clear(root, pathsHeldOpen(id), target);
    } catch {
      db.write((tx) => quota.invalidate(tx, id));
      throw new KodaError('storage.dir_unavailable');
    }
    if (target === null || freed > 0) {
      db.write((tx) => {
        if (target === null)
          tx.conn.prepare('update agents set cache_cleared_at=? where id=?').run(clock.now(), id);
        quota.applyDelta(tx, id, { cache: -freed });
      });
    }
    return freed;
  }

  return {
    clearCache(agentId?: string) {
      const ids =
        agentId === undefined
          ? (db.conn.prepare('select id from agents').pluck().all() as string[])
          : [agentId];
      const freedBytes = ids.reduce((n, id) => n + trim(id, null), 0);
      return { freedBytes };
    },
    evict(id: string) {
      const current = quota.read(id);
      if (current.recountedAt === null || !quota.measuredHere(id) || quota.pending(id))
        throw new KodaError('db.busy');
      const share = cacheShare(current);
      if (share !== null && current.cache > share)
        trim(id, { measured: current.cache, goal: Math.floor(share * 0.8) });
    },
  };
}
