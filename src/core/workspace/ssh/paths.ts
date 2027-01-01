import { posix, win32 } from 'node:path';
import { KodaError } from '../../kernel';
import type { HostDriver, HostFiles, HostStat } from '../../hosts';
import { assertInScope } from '../guard';
import { fsFailure, scopeRace } from '../local/verified';
import type { ScopeGuard, WorkspaceStat } from '../ports';

/**
 * L09 §5.9 on a host. The host resolves the folder of a path, the Core compares the result
 * with the scope, and the call uses the path that was resolved. No handle can be checked over this
 * protocol, so a change on the host between two of these steps is seen only where a call says so.
 */

export interface HostFilesEnv {
  guard: ScopeGuard;
  /** The driver of the connection that is up, or of a new one. */
  driver(signal?: AbortSignal): Promise<HostDriver>;
  /** A name that no other file has. */
  token(): string;
  now(): number;
  /** Takes a file away later, when the link is gone (R5316). */
  remains(path: string): void;
}

/** The host names no device and no inode. */
export const toStat = ({ kind, size, mtimeMs, mode }: HostStat): WorkspaceStat => ({
  kind,
  size,
  mtimeMs,
  mode,
  dev: 0,
  ino: 0,
  nlink: 1,
});

/** How the system that an absolute path is from spells its names. */
export const rulesOf = (path: string): typeof posix =>
  /^(?:[A-Za-z]:[\\/]|\\\\)/.test(path) ? win32 : posix;
/** Windows gives one name back in another spelling of its letters. */
const samePlace = (a: string, b: string) =>
  a === b || (rulesOf(a) === win32 && a.toLowerCase() === b.toLowerCase());

const withCode = (code: string) => Object.assign(new Error(code), { code });

/** A failure of a file call, as the rest of the Core knows it. */
export function hostFailure(error: unknown, path: string): KodaError {
  const { code } = error as { code?: unknown };
  if (code === 'EACCES')
    return new KodaError('host.path_denied', { detail: rulesOf(path).basename(path) });
  return fsFailure(error, path);
}
export const missing = (path: string) => fsFailure(withCode('ENOENT'), path);
export const wrongKind = (code: 'EISDIR' | 'ENOTDIR', path: string) =>
  fsFailure(withCode(code), path);
export const taken = (path: string) => fsFailure(withCode('EEXIST'), path);

/** The deepest folder that is there, resolved, and the rest of the path (step 2). */
export async function realpathOf(files: HostFiles, path: string): Promise<string> {
  const rules = rulesOf(path);
  const rest: string[] = [];
  let current = path;
  for (;;) {
    // The server gives an answer for a last name that is not there, so both are asked.
    const real = files.realpath(current);
    real.catch(() => undefined);
    const stat = await files.stat(current).catch((error: unknown) => {
      throw hostFailure(error, path);
    });
    if (stat) {
      const known = await real.catch((error: unknown) => {
        throw hostFailure(error, path);
      });
      return rest.length === 0 ? known : rules.join(known, ...rest.reverse());
    }
    const parent = rules.dirname(current);
    if (parent === current) return path;
    rest.push(rules.basename(current));
    current = parent;
  }
}

/** A folder that is one itself, and not a link to one. */
export async function folderAt(
  env: HostFilesEnv,
  files: HostFiles,
  path: string,
  access: 'read' | 'write',
): Promise<string> {
  const real = files.realpath(path);
  real.catch(() => undefined);
  try {
    const stat = await files.lstat(path);
    if (!stat) throw missing(path);
    if (stat.kind === 'symlink') throw scopeRace(path);
    if (stat.kind !== 'dir') throw wrongKind('ENOTDIR', path);
    const found = await real;
    assertInScope(env.guard, found, access);
    return found;
  } catch (error) {
    throw hostFailure(error, path);
  }
}

export interface Located {
  /** The folder, resolved, and the name in it. */
  path: string;
  stat: HostStat | null;
}

/** The place of a file, with its folder resolved and checked (steps 3 and 4). */
export async function locate(
  env: HostFilesEnv,
  files: HostFiles,
  path: string,
  access: 'read' | 'write',
  /** What a link in this place means. Reading and writing never follow one. */
  link: 'refuse' | 'keep' = 'refuse',
): Promise<Located> {
  const rules = rulesOf(path);
  const name = rules.basename(path);
  const parent = rules.dirname(path);
  const real = files.realpath(parent);
  real.catch(() => undefined);
  try {
    const folder = await files.lstat(parent);
    if (!folder) throw missing(path);
    if (folder.kind === 'symlink') throw scopeRace(path);
    if (folder.kind !== 'dir') throw wrongKind('ENOTDIR', path);
    const place = rules.join(await real, name);
    assertInScope(env.guard, place, access);
    const stat = await files.lstat(place);
    if (stat?.kind === 'symlink' && link === 'refuse') throw scopeRace(path);
    return { path: place, stat };
  } catch (error) {
    throw hostFailure(error, path);
  }
}

/** Whether a path that was resolved still leads to itself. */
export async function stays(files: HostFiles, path: string): Promise<boolean> {
  return samePlace(await files.realpath(path), path);
}
/** Whether the folder still leads where it did (step 5). */
export async function recheck(files: HostFiles, { path }: Located): Promise<void> {
  if (!(await stays(files, rulesOf(path).dirname(path)))) throw scopeRace(path);
}
