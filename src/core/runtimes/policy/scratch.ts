import type { BigIntStats } from 'node:fs';
import { lstat, mkdir, mkdtemp, open, realpath, rmdir, unlink } from 'node:fs/promises';
import { isAbsolute, join } from 'node:path';
import { KodaError, dataDirLayout } from '../../kernel';

const denied = () => new KodaError('runtime.blocked_by_policy');
const names = new Set(['instructions.txt', 'mcp.json', 'settings.json']);
const posix = process.platform !== 'win32';

function sameEntry(first: BigIntStats, now: BigIntStats) {
  return (
    first.ino !== 0n &&
    first.ino === now.ino &&
    first.dev === now.dev &&
    first.birthtimeNs === now.birthtimeNs
  );
}

async function pin(dir: string, privateMode: boolean) {
  const first = await lstat(dir, { bigint: true });
  const check = async () => {
    const now = await lstat(dir, { bigint: true });
    if (
      !now.isDirectory() ||
      !sameEntry(first, now) ||
      (privateMode && posix && (now.mode & 0o777n) !== 0o700n) ||
      (await realpath(dir)) !== dir
    )
      throw denied();
  };
  await check();
  return check;
}

/** Write through the original handle only. Never unlink a replacement at the same path. */
export async function privateRuntimeFile(
  path: string,
  body: string | Uint8Array,
  check?: () => Promise<void>,
) {
  await check?.();
  const handle = await open(path, 'wx', 0o600);
  const owned = await handle.stat({ bigint: true }).catch(async () => {
    await handle.close();
    throw denied();
  });
  async function same() {
    await check?.();
    const now = await lstat(path, { bigint: true }).catch(() => null);
    return !!now && now.isFile() && sameEntry(owned, now);
  }
  async function remove() {
    if (await same()) await unlink(path);
  }
  try {
    try {
      if (posix && (owned.mode & 0o777n) !== 0o600n) throw denied();
      if (!(await same())) throw denied();
      await handle.writeFile(body);
      if (!(await same())) throw denied();
    } finally {
      await handle.close();
    }
    return remove;
  } catch {
    await remove().catch(() => {});
    throw denied();
  }
}

/** The Core owns temporary launch files outside the tool-visible workspace. */
export async function createRuntimeScratch(root: string) {
  if (!isAbsolute(root) || (await lstat(root)).isSymbolicLink()) throw denied();
  const base = await realpath(root);
  const rootCurrent = await pin(base, true);
  const { tmp } = dataDirLayout(base);
  await mkdir(tmp, { mode: 0o700 }).catch((e: NodeJS.ErrnoException) => {
    if (e.code !== 'EEXIST') throw e;
  });
  await rootCurrent();
  const parentCurrent = await pin(tmp, false);
  const dir = await mkdtemp(join(tmp, 'runtime-'));
  const dirCurrent = await pin(dir, true);
  const files = new Set<() => Promise<void>>();
  const writing = new Set<Promise<void>>();
  let closed: Promise<void> | undefined;
  const check = async () => {
    await rootCurrent();
    await parentCurrent();
    await dirCurrent();
  };
  async function close() {
    await Promise.allSettled(writing);
    await check();
    for (const remove of files) await remove();
    await check();
    await rmdir(dir);
  }
  await check();
  return {
    dir,
    check,
    async write(name: string, bytes: Uint8Array) {
      if (closed || !names.has(name)) throw denied();
      const ready = privateRuntimeFile(join(dir, name), bytes, check).then((remove) => {
        files.add(remove);
      });
      writing.add(ready);
      try {
        await ready;
      } finally {
        writing.delete(ready);
      }
    },
    close: () => (closed ??= close()),
  };
}
