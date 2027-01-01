import { existsSync, lstatSync, readdirSync, realpathSync } from 'node:fs';
import { join, sep, isAbsolute, relative } from 'node:path';
import type { AppStorageStats, StorageStats } from '@koda/contracts/entities/storage';
import type { Db } from '../db';
import { KodaError } from '../kernel';
import type { StorageLayout } from './layout';
import type { DiskMonitor } from './ports';

/** Bytes of a file or a directory tree (symlinks not followed); 0 when absent. */
export function sizeOf(path: string): number {
  if (!existsSync(path)) return 0;
  const stat = lstatSync(path);
  if (!stat.isDirectory()) return stat.isFile() ? stat.size : 0;
  let total = 0;
  for (const name of readdirSync(path)) total += sizeOf(join(path, name));
  return total;
}

function under(parent: string, path: string) {
  const rel = relative(parent, path);
  return rel !== '..' && !rel.startsWith('..' + sep) && !isAbsolute(rel);
}

function outputBytes(layout: StorageLayout, paths: readonly string[]) {
  const root = realpathSync.native(layout.root);
  const roots: string[] = [];
  let bytes = 0;
  for (const path of [...new Set(paths)].sort((a, b) => a.length - b.length)) {
    if (!path || !existsSync(path)) continue;
    const real = realpathSync.native(path);
    if (!isAbsolute(path) || relative(path, real) !== '' || under(real, root) || under(root, real))
      throw new KodaError('storage.dir_unavailable');
    if (roots.some((parent) => under(parent, real))) continue;
    roots.push(real);
    bytes += sizeOf(real);
  }
  return bytes;
}

function managed(path: string) {
  const stat = lstatSync(path, { throwIfNoEntry: false });
  if (!stat) return false;
  if (!stat.isDirectory() || relative(path, realpathSync.native(path)) !== '')
    throw new KodaError('storage.dir_unavailable');
  return true;
}

/** Staged blobs have a reservation. Agent caches belong to L10's per-agent category. */
export function workspaceUsage(layout: StorageLayout, paths: readonly string[]) {
  const blobsBytes = managed(layout.blobsSha) ? sizeOf(layout.blobsSha) : 0;
  const profiles = join(layout.root, 'browser-profiles');
  const browserProfilesBytes = managed(profiles) ? sizeOf(profiles) : 0;
  const caches = managed(layout.cache) ? readdirSync(layout.cache) : [];
  let cacheBytes = 0;
  let workspaceBytes = blobsBytes + browserProfilesBytes + outputBytes(layout, paths);
  for (const name of caches) {
    const bytes = sizeOf(join(layout.cache, name));
    cacheBytes += bytes;
    if (name !== 'agents') workspaceBytes += bytes;
  }
  return { blobsBytes, cacheBytes, browserProfilesBytes, workspaceBytes };
}

function mcpUsage(root: (() => string) | undefined) {
  const unknown = { mcpBytes: null, runtimeBytes: null };
  if (!root) return unknown;
  try {
    const path = root();
    let mcpBytes = 0,
      runtimeBytes = 0;
    if (!managed(path)) return { mcpBytes, runtimeBytes };
    for (const name of readdirSync(path)) {
      const bytes = sizeOf(join(path, name));
      mcpBytes += bytes;
      if (name === 'runtime') runtimeBytes = bytes;
    }
    return { mcpBytes, runtimeBytes };
  } catch {
    // An unavailable profile must not hide disk pressure in the main data directory.
    return unknown;
  }
}

/**
 * `storage.stats` (L02 §3, §5.12), measured on the Core thread (no read workers in M1).
 * `freeDiskBytes` is `null` when the volume
 * cannot be measured.
 */
export function storageStats(deps: {
  db: Db;
  layout: StorageLayout;
  disk: DiskMonitor;
  mcpRoot: (() => string) | undefined;
  workspaceAgentsDir: string;
  outputDirs: readonly string[];
}): StorageStats {
  const { layout } = deps;
  const free = deps.disk.freeBytes();
  return {
    dataDir: layout.root,
    dbBytes: sizeOf(layout.db),
    walBytes: sizeOf(`${layout.db}-wal`),
    ...workspaceUsage(layout, [deps.workspaceAgentsDir, ...deps.outputDirs]),
    blobCount: deps.db.conn.prepare('select count(*) from blobs').pluck().get() as number,
    backupsBytes: sizeOf(layout.backups),
    logsBytes: sizeOf(layout.logs),
    ...mcpUsage(deps.mcpRoot),
    freeDiskBytes: free === undefined ? null : Math.max(0, Math.trunc(free)),
    diskState: deps.disk.state(),
  };
}

/** L26 `app.storageStats`: the data folder's size for Settings → Privacy & data. */
export function appStorageStats(stats: StorageStats, layout: StorageLayout): AppStorageStats {
  return {
    dataDir: stats.dataDir,
    totalBytes: sizeOf(layout.root),
    dbBytes: stats.dbBytes + stats.walBytes + sizeOf(`${layout.db}-shm`),
    blobBytes: stats.blobsBytes,
    browserProfilesBytes: stats.browserProfilesBytes,
  };
}
