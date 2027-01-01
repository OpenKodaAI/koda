import { constants, type Stats } from 'node:fs';
import { mkdir, open, readdir, realpath, type FileHandle } from 'node:fs/promises';
import { dirname, join, relative, sep } from 'node:path';
import type { Lease } from './cache';
import type { Git } from './commands';
import { invalid } from './policy';
import { directory, sameFile, statOrNull } from './private-paths';
import { isWithin } from '../workspace';

export interface Store {
  path: string;
  allowed(path: string): boolean;
}

export async function checked(store: Store, path: string) {
  if (!isWithin(path, store.path) || !store.allowed(path)) throw invalid();
  let current = store.path;
  for (const part of ['', ...relative(store.path, path).split(sep).filter(Boolean)]) {
    current = join(current, part);
    if (!store.allowed(current)) throw invalid();
    const info = await statOrNull(current);
    if (!info) return null;
    if (info.isSymbolicLink()) throw invalid();
    if (current === path) {
      if (relative(path, await realpath(path)) !== '') throw invalid();
      return info;
    }
    if (!info.isDirectory()) throw invalid();
  }
  throw invalid();
}

async function verify(store: Store, path: string, fd: FileHandle, start: Stats) {
  const current = await checked(store, path);
  const stat = await fd.stat();
  if (
    !current ||
    !sameFile(start, current) ||
    !sameFile(start, stat) ||
    !stat.isFile() ||
    stat.nlink !== 1 ||
    stat.ctimeMs !== start.ctimeMs ||
    stat.size !== start.size
  )
    throw invalid();
}

/** Source and cached object packs are untrusted. Never link them into a live object database. */
export async function contents<T>(
  store: Store,
  path: string,
  read: (fd: FileHandle, size: number) => Promise<T>,
) {
  const stat = await checked(store, path);
  if (!stat) return;
  if (!stat.isFile() || stat.nlink !== 1) throw invalid();
  const fd = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  try {
    await verify(store, path, fd, stat);
    const value = await read(fd, stat.size);
    await verify(store, path, fd, stat);
    return value;
  } finally {
    await fd.close();
  }
}

export async function* slices(fd: FileHandle, size: number, signal: AbortSignal) {
  const buffer = Buffer.alloc(Math.min(128 * 1024, size));
  for (let offset = 0; offset < size;) {
    signal.throwIfAborted();
    const { bytesRead } = await fd.read(buffer, 0, Math.min(size - offset, buffer.length), offset);
    if (!bytesRead) throw invalid();
    yield buffer.subarray(0, bytesRead);
    offset += bytesRead;
  }
}

async function names(store: Store, path: string, signal: AbortSignal) {
  signal.throwIfAborted();
  const stat = await checked(store, path);
  if (!stat?.isDirectory()) throw invalid();
  const result = await readdir(path);
  const after = await checked(store, path);
  if (!after || !sameFile(after, stat)) throw invalid();
  return result;
}

async function* objects(store: Store, signal: AbortSignal) {
  const base = join(store.path, 'objects');
  for (const folder of await names(store, base, signal)) {
    if (folder !== 'pack' && !/^[a-f0-9]{2}$/.test(folder)) continue;
    const pattern =
      folder === 'pack'
        ? /^pack-(?:[a-f0-9]{40}|[a-f0-9]{64})\.(?:pack|idx)$/
        : /^(?:[a-f0-9]{38}|[a-f0-9]{62})$/;
    for (const file of await names(store, join(base, folder), signal)) {
      if (pattern.test(file)) yield join('objects', folder, file);
    }
  }
}

async function copy(git: Git, lease: Lease, store: Store, name: string, path: string) {
  const copied = await contents(store, join(store.path, name), async (source, size) => {
    lease.reserve(size);
    const target = await open(path, 'wx', 0o600);
    try {
      for await (const bytes of slices(source, size, git.signal)) await target.writeFile(bytes);
    } finally {
      await target.close();
    }
    return true;
  });
  if (!copied) throw invalid();
}

export async function copyObjects(git: Git, lease: Lease, store: Store, added?: string[]) {
  for await (const name of objects(store, git.signal)) {
    git.signal.throwIfAborted();
    const dest = join(git.repo, name);
    const parent = dirname(dest);
    if (!(await statOrNull(parent))) await mkdir(parent, { mode: 0o700 });
    await directory(parent);
    if (added && (await statOrNull(dest))) continue;
    await copy(git, lease, store, name, dest);
    added?.push(dest);
  }
}
