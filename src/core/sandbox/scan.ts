import { constants, type BigIntStats, type Dirent, type Stats } from 'node:fs';
import { lstat, open, opendir, readlink, realpath, type FileHandle } from 'node:fs/promises';
import { join, resolve, sep } from 'node:path';
import { realpathDeep } from '../workspace';
import { KodaError } from '../kernel';

/** Walk every directory, including hidden ones and dependencies. Never let an ignore file
 * define the sandbox boundary. A partial inventory must not be accepted as complete. */
export async function walkRoots(
  roots: readonly string[],
  visit: (path: string, entry: Dirent) => void | Promise<void>,
  platform: NodeJS.Platform = process.platform,
) {
  const stack = [...roots];
  const visited = new Set<string>();
  while (stack.length > 0) {
    const dir = stack.pop();
    if (!dir || visited.has(dir)) continue;
    visited.add(dir);
    try {
      await verifiedDirectory(dir, platform, async (ref) => {
        for await (const entry of await opendir(ref)) {
          const path = join(dir, entry.name);
          if (entry.isDirectory()) stack.push(path);
          try {
            await visit(path, entry);
          } catch (error) {
            if (!missing(error)) throw error;
          }
        }
      });
    } catch (error) {
      if (!missing(error)) throw error;
    }
  }
}

async function verifiedDirectory(
  dir: string,
  platform: NodeJS.Platform,
  visit: (ref: string) => Promise<void>,
) {
  if (platform !== 'win32') return withVerified(dir, true, (_fh, ref) => visit(ref));
  // Windows has no O_DIRECTORY or O_NOFOLLOW. Reject reparse points and compare the directory
  // before and after traversal. Consumers still re-verify each handle before reading any bytes.
  const before = await lstat(dir);
  if (!before.isDirectory() || (await realpath(dir)) !== dir)
    throw new KodaError('guardrail.scope_race');
  await visit(dir);
  const now = await lstat(dir);
  if (now.dev !== before.dev || now.ino !== before.ino || (await realpath(dir)) !== dir) {
    throw new KodaError('guardrail.scope_race');
  }
}

export function fileStamp(stat: BigIntStats) {
  return [stat.dev, stat.ino, stat.size, stat.mtimeNs, stat.ctimeNs].join(':');
}

// Stats exposes time in fractional milliseconds. Reconstruct it without first converting
// epoch nanoseconds to a Number, which would silently round the low bits.
function milliseconds(value: string) {
  const ns = BigInt(value);
  return Number(ns / 1_000_000_000n) * 1_000 + Number(ns % 1_000_000_000n) / 1_000_000;
}

export function sameStamp(saved: string | undefined, current: Stats) {
  if (!saved) return false;
  const [dev, ino, size, mtime, ctime] = saved.split(':');
  if (!mtime || !ctime) return false;
  return (
    Number(dev) === current.dev &&
    Number(ino) === current.ino &&
    Number(size) === current.size &&
    milliseconds(mtime) === current.mtimeMs &&
    milliseconds(ctime) === current.ctimeMs
  );
}

/** Without confinement only the run's declared writable paths have observable provenance. */
export async function observeWrites(
  paths: readonly string[],
  platform: NodeJS.Platform = process.platform,
) {
  const roots = await scanRoots(paths);
  const collect = async () => {
    const files = new Map<string, string>();
    await walkRoots(
      roots,
      async (path, entry) => {
        if (!entry.isFile()) return;
        const stat = await lstat(path, { bigint: true });
        if (stat.isFile()) files.set(path, fileStamp(stat));
      },
      platform,
    );
    return files;
  };
  const before = await collect();
  return async () => {
    const after = await collect();
    return [...after.keys()].filter((path) => before.get(path) !== after.get(path));
  };
}

export function missing(error: unknown) {
  return error instanceof Error && 'code' in error && error.code === 'ENOENT';
}

export function under(path: string, roots: readonly string[]) {
  return roots.some((root) => path === root || path.startsWith(root + sep));
}

/** The ancestors of a temp directory may themselves be OS aliases (/var on macOS). */
export async function scanRoots(roots: readonly string[]) {
  const out = new Set<string>();
  for (const raw of roots) {
    const path = resolve(raw);
    const stat = await lstat(path).catch((error: unknown) => {
      if (!missing(error)) throw error;
    });
    if (stat && !stat.isDirectory()) throw new KodaError('guardrail.scope_race');
    out.add(await realpathDeep(path));
  }
  return [...out];
}

const { O_RDONLY, O_NOFOLLOW, O_DIRECTORY, O_NONBLOCK } = constants;

export async function withVerified<T>(
  path: string,
  directory: boolean,
  fn: (fh: FileHandle, ref: string) => Promise<T>,
): Promise<T> {
  const flags = O_RDONLY | O_NOFOLLOW | O_NONBLOCK | (directory ? O_DIRECTORY : 0);
  const fh = await open(path, flags);
  try {
    const ref = process.platform === 'linux' ? `/proc/self/fd/${fh.fd}` : path;
    const resolved = ref === path ? await realpath(path) : await readlink(ref);
    const st = await fh.stat();
    const now = await lstat(path);
    if (
      resolved !== path ||
      now.ino !== st.ino ||
      now.dev !== st.dev ||
      (directory ? !st.isDirectory() : !st.isFile())
    ) {
      throw new KodaError('guardrail.scope_race');
    }
    return await fn(fh, ref);
  } finally {
    await fh.close();
  }
}
