import { constants, promises as fsp, type Stats } from 'node:fs';
import type { FileHandle } from 'node:fs/promises';
import { dirname, basename, join } from 'node:path';
import { KodaError } from '../../kernel';
import type { FileReview } from './review';
import { assertInScope } from '../guard';
import type { ScopeGuard, WorkspaceStat } from '../ports';

/**
 * L09 §5.9 steps 4–6 on the local file system. Every member that opens, creates or renames a path
 * opens it with `O_NOFOLLOW`, re-resolves the handle (`/proc/self/fd/N` on Linux), checks the real
 * path against the scope and compares `dev`/`ino` of the handle with a fresh `lstat`. On Linux the
 * verified directory is then addressed through its handle (`/proc/self/fd/N/<name>`), so a parent
 * swapped after the check cannot redirect the operation. macOS re-resolves by `realpath` after the
 * open (`F_GETPATH` is not reachable from Node; m3-verify, R3).
 */

const { O_NOFOLLOW, O_RDONLY, O_DIRECTORY } = constants;

/**
 * Windows has no `O_NOFOLLOW` (Node leaves it undefined, so the open follows links and
 * junctions): a final reparse point is refused by `lstat` before the open (§5.9 step 4, "Windows:
 * reject reparse points"), and a swap between that `lstat` and the open still fails the `dev`/`ino`
 * comparison of the handle with a fresh `lstat` below.
 */
function lacksNoFollow(env: FsEnv): boolean {
  return env.platform === 'win32' || !O_NOFOLLOW;
}

export interface FsEnv {
  review?: FileReview;
  guard: ScopeGuard;
  platform: NodeJS.Platform;
  /** `/proc` (tests point it at a fixture tree for the listening-port reader only). */
  procRoot: string;
}

export function scopeRace(path: string): KodaError {
  return new KodaError('guardrail.scope_race', { detail: `handle moved: ${basename(path)}` });
}

export function toStat(st: Stats): WorkspaceStat {
  const kind = st.isFile()
    ? 'file'
    : st.isDirectory()
      ? 'dir'
      : st.isSymbolicLink()
        ? 'symlink'
        : 'other';
  return {
    kind,
    size: st.size,
    mtimeMs: Math.trunc(st.mtimeMs),
    mode: st.mode & 0o7777,
    dev: st.dev,
    ino: st.ino,
    nlink: st.nlink,
  };
}

function errno(error: unknown): string | undefined {
  return typeof error === 'object' && error !== null && 'code' in error
    ? String((error as { code: unknown }).code)
    : undefined;
}

/** Maps a Node fs failure to a catalogued code; KodaErrors pass through. */
export function fsFailure(error: unknown, path: string): KodaError {
  if (error instanceof KodaError) return error;
  const code = errno(error);
  const name = basename(path);
  if (code === 'ENOENT') return new KodaError('fs.not_found', { detail: name });
  if (code === 'ELOOP') return scopeRace(path);
  if (code === 'EEXIST') {
    return new KodaError('tool.invalid_input', { params: { reason: 'exists' }, detail: name });
  }
  if (code === 'EISDIR' || code === 'ENOTDIR' || code === 'ENOTEMPTY') {
    return new KodaError('tool.invalid_input', { params: { reason: code }, detail: name });
  }
  return new KodaError('core.internal', { detail: `${code ?? 'fs'} on ${name}` });
}

/** Where the handle really points (step 4). */
async function handlePath(env: FsEnv, fh: FileHandle, path: string): Promise<string> {
  if (env.platform === 'linux') return fsp.readlink(`/proc/self/fd/${fh.fd}`);
  return fsp.realpath(path);
}

export interface Verified {
  fh: FileHandle;
  /** The real path the handle resolves to. */
  real: string;
  stat: Stats;
  /** A path that names this handle's object (the handle itself on Linux). */
  ref: string;
}

/** With exact numbers, because those of Windows can be over 2^53 (R5416). */
async function checkNamedIdentity(path: string, fh: FileHandle) {
  const expected = await fh.stat({ bigint: true });
  const named = await fsp.lstat(path, { bigint: true }).catch((error: unknown) => {
    if (errno(error) === 'ENOENT') return null;
    throw fsFailure(error, path);
  });
  if (!named || named.isSymbolicLink() || named.dev !== expected.dev || named.ino !== expected.ino)
    throw scopeRace(path);
}

/** Opens `path` (no final symlink), re-resolves the handle and checks scope and identity. */
export async function openVerified(
  env: FsEnv,
  path: string,
  access: 'read' | 'write',
  flags = O_RDONLY,
): Promise<Verified> {
  if (lacksNoFollow(env) && (await fsp.lstat(path).catch(() => null))?.isSymbolicLink()) {
    throw scopeRace(path);
  }
  let fh: FileHandle;
  try {
    fh = await fsp.open(path, flags | O_NOFOLLOW);
  } catch (error) {
    // `O_DIRECTORY | O_NOFOLLOW` on a link answers ENOTDIR on Linux: a link where a checked
    // directory was is a swap after the check.
    const link = (await fsp.lstat(path).catch(() => null))?.isSymbolicLink() ?? false;
    throw link ? scopeRace(path) : fsFailure(error, path);
  }
  try {
    const real = await handlePath(env, fh, path);
    assertInScope(env.guard, real, access);
    const stat = await fh.stat();
    await checkNamedIdentity(path, fh);
    const ref = env.platform === 'linux' ? `/proc/self/fd/${fh.fd}` : real;
    return { fh, real, stat, ref };
  } catch (error) {
    await fh.close();
    throw fsFailure(error, path);
  }
}

/** Opens the directory `dir` verified and runs `fn` with a reference that addresses it. */
export async function withDir<T>(
  env: FsEnv,
  dir: string,
  access: 'read' | 'write',
  fn: (v: Verified) => Promise<T>,
): Promise<T> {
  const v = await openVerified(env, dir, access, O_RDONLY | O_DIRECTORY);
  try {
    return await fn(v);
  } finally {
    await v.fh.close();
  }
}

/** Re-checks an open directory handle just before a rename (step 5). */
export async function recheckDir(env: FsEnv, v: Verified, access: 'read' | 'write') {
  await checkNamedIdentity(v.real, v.fh);
  const real = await handlePath(env, v.fh, v.real);
  if (real !== v.real) throw scopeRace(v.real);
  assertInScope(env.guard, real, access);
}

/** `lstat` that answers `null` for a missing path. */
export async function lstatOrNull(path: string): Promise<Stats | null> {
  try {
    return await fsp.lstat(path);
  } catch (error) {
    if (errno(error) === 'ENOENT') return null;
    throw fsFailure(error, path);
  }
}

/** Deepest existing ancestor realpathed, plus the rest (L09 §5.9 step 2). */
export async function realpathDeep(path: string): Promise<string> {
  const rest: string[] = [];
  let current = path;
  for (;;) {
    try {
      const real = await fsp.realpath(current);
      return rest.length === 0 ? real : join(real, ...rest.reverse());
    } catch (error) {
      if (errno(error) !== 'ENOENT' && errno(error) !== 'ENOTDIR') throw fsFailure(error, path);
      const parent = dirname(current);
      if (parent === current) return path;
      rest.push(basename(current));
      current = parent;
    }
  }
}

export { errno };
