import type { Stats } from 'node:fs';
import { lstat, mkdir, realpath, readdir, unlink, rmdir } from 'node:fs/promises';
import { dirname, isAbsolute, join, relative } from 'node:path';
import { KodaError } from '../kernel';

const unavailable = () => new KodaError('storage.dir_unavailable');

export function missing(error: unknown) {
  return typeof error === 'object' && !!error && 'code' in error && error.code === 'ENOENT';
}
export async function statOrNull(path: string) {
  try {
    return await lstat(path);
  } catch (error) {
    if (missing(error)) return null;
    throw error;
  }
}
export function sameFile(a: Stats, b: Stats) {
  return a.dev === b.dev && a.ino === b.ino;
}

export async function directory(path: string, expected?: Stats) {
  const stat = await lstat(path);
  if (
    !stat.isDirectory() ||
    (expected && !sameFile(stat, expected)) ||
    relative(path, await realpath(path)) !== ''
  )
    throw unavailable();
  return stat;
}

/** The parent data directory already exists. Verify every new or reused descendant. */
export async function repos(cache: string, agentId: string, create: boolean) {
  if (!isAbsolute(cache)) throw unavailable();
  await directory(dirname(cache));
  let path = cache;
  for (const part of ['', 'agents', agentId, 'repos']) {
    path = join(path, part);
    const current = await statOrNull(path);
    if (!current) {
      if (!create) return;
      try {
        await mkdir(path, { mode: 0o700 });
      } catch (error) {
        if (!(await statOrNull(path))) throw error;
      }
    }
    await directory(path);
  }
  return path;
}

/** Recheck the root and each parent before unlinking, with no recursive rm or link following. */
export async function walkPrivate(
  root: string,
  expected: Stats,
  mode: 'sample' | 'verify' | 'remove' = 'verify',
): Promise<number> {
  const remove = mode === 'remove';
  const dir = await directory(root, expected);
  let size = 0;
  for (const name of await readdir(root)) {
    const path = join(root, name);
    const stat = await statOrNull(path);
    // Pack and lock names can disappear between readdir and lstat while Git runs.
    if (!stat) continue;
    if (stat.isDirectory()) {
      size += await walkPrivate(path, stat, mode);
      continue;
    }
    // Git probes symlink support and can unlink a lock between readdir and lstat.
    // Charge only the entry during polling. The mandatory final walk rejects links.
    if (mode === 'sample' && (stat.isSymbolicLink() || (stat.isFile() && stat.nlink === 0))) {
      size += stat.size;
      continue;
    }
    if (!stat.isFile() || stat.nlink !== 1) throw unavailable();
    if (remove) {
      await directory(root, dir);
      const current = await lstat(path);
      if (!current.isFile() || !sameFile(current, stat) || current.nlink !== 1) throw unavailable();
      await unlink(path);
    }
    size += stat.size;
  }
  if (remove) {
    await directory(root, dir);
    await rmdir(root);
  }
  return size;
}
