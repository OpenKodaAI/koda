import { isKodaError, KodaError } from '../../kernel';
import type { HostFiles } from '../../hosts';
import { MAX_WHOLE_READ_BYTES, sha256Hex } from '../local/fs-ops';
import { scopeRace } from '../local/verified';
import type { WorkspaceFile, WorkspaceStat } from '../ports';
import {
  folderAt,
  hostFailure,
  locate,
  missing,
  recheck,
  rulesOf,
  stays,
  taken,
  toStat,
  wrongKind,
  type HostFilesEnv,
} from './paths';

/** Reading and writing one file on a host (L24b §5.5). */

const refused = (reason: string, path: string) =>
  new KodaError('tool.invalid_input', { params: { reason }, detail: rulesOf(path).basename(path) });

export async function readFile(
  env: HostFilesEnv,
  path: string,
  range?: { offset: number; length: number },
): Promise<{ bytes: Uint8Array; stat: WorkspaceStat }> {
  const { files } = await env.driver();
  const at = await locate(env, files, path, 'read');
  if (!at.stat) throw missing(path);
  if (at.stat.kind === 'dir') throw wrongKind('EISDIR', path);
  if (at.stat.kind !== 'file') throw refused('not_regular_file', path);
  const { size } = at.stat;
  if (!range && size > MAX_WHOLE_READ_BYTES) throw refused('too_large', path);
  const { offset, length } = range ?? { offset: 0, length: size };
  try {
    const bytes = await files.read(at.path, {
      offset,
      length: Math.max(0, Math.min(length, size - offset)),
    });
    // Opening follows a link. One that took the place of the file meanwhile shows here.
    if (!(await stays(files, at.path))) throw scopeRace(path);
    return { bytes: new Uint8Array(bytes), stat: toStat(at.stat) };
  } catch (error) {
    throw hostFailure(error, path);
  }
}

export async function readOrNull(env: HostFilesEnv, path: string): Promise<WorkspaceFile | null> {
  try {
    const { bytes, stat } = await readFile(env, path);
    return { path, bytes, mode: stat.mode, sha256: sha256Hex(bytes) };
  } catch (error) {
    if (error instanceof KodaError && error.code === 'fs.not_found') return null;
    throw error;
  }
}

const stale = (path: string) =>
  new KodaError('tool.stale_file', { detail: rulesOf(path).basename(path) });

const isOffline = (error: unknown) => isKodaError(error) && error.code === 'host.offline';

/**
 * Does the work of a file that has no name yet, and removes it when that fails. A link that is gone
 * cannot: the project of the user would keep the file, so the next link removes it (R5316).
 */
export async function passing(
  env: HostFilesEnv,
  files: HostFiles,
  temporary: string,
  work: () => Promise<void>,
): Promise<void> {
  try {
    await work();
  } catch (error) {
    await files.remove(temporary).catch((failure: unknown) => {
      if (isOffline(failure)) env.remains(temporary);
    });
    throw error;
  }
}

/** A new file beside the old one, which then takes its place in one step. */
export async function writeFile(
  env: HostFilesEnv,
  path: string,
  data: Uint8Array,
  opts: { expectSha256?: string; expectMtimeMs?: number; mode?: number },
): Promise<WorkspaceStat> {
  const { files } = await env.driver();
  const at = await locate(env, files, path, 'write');
  if (at.stat?.kind === 'dir') throw wrongKind('EISDIR', path);
  if (opts.expectMtimeMs !== undefined || opts.expectSha256 !== undefined) {
    if (!at.stat) throw stale(path);
    if (opts.expectMtimeMs !== undefined && at.stat.mtimeMs !== opts.expectMtimeMs)
      throw stale(path);
    if (opts.expectSha256 !== undefined) {
      const current = await readFile(env, path);
      if (sha256Hex(current.bytes) !== opts.expectSha256) throw stale(path);
    }
  }
  const mode = opts.mode ?? (at.stat ? at.stat.mode & 0o777 : 0o644);
  const temporary = `${at.path}.koda-tmp-${env.token()}`;
  try {
    await passing(env, files, temporary, async () => {
      await files.create(temporary, data, mode);
      // The mask of the server took away what the mode gives to others.
      if (mode & 0o022) await files.chmod(temporary, mode);
      await recheck(files, at);
      const now = await files.lstat(at.path);
      if (now?.kind === 'symlink') throw scopeRace(path);
      if (now?.kind === 'dir') throw wrongKind('EISDIR', path);
      await files.replace(temporary, at.path);
    });
    const written = await files.lstat(at.path);
    if (!written) throw missing(path);
    return toStat(written);
  } catch (error) {
    throw hostFailure(error, path);
  }
}

/** The protocol calls a name that is taken a failure like any other. */
export async function makeFolder(files: HostFiles, path: string, mode: number): Promise<void> {
  try {
    await files.mkdir(path, mode);
  } catch (error) {
    if (await files.lstat(path).catch(() => null)) throw taken(path);
    throw hostFailure(error, path);
  }
}

/** Creates what is missing of a folder path, one name at a time. */
export async function makeFolders(env: HostFilesEnv, path: string): Promise<void> {
  const { files } = await env.driver();
  const rules = rulesOf(path);
  const names: string[] = [];
  let current = path;
  for (;;) {
    const stat = await files.lstat(current).catch((error: unknown) => {
      throw hostFailure(error, path);
    });
    if (stat && stat.kind !== 'dir') throw wrongKind('ENOTDIR', current);
    const parent = rules.dirname(current);
    if (stat || parent === current) break;
    names.push(rules.basename(current));
    current = parent;
  }
  for (const name of names.reverse()) {
    current = rules.join(current, name);
    await makeFolder(files, (await locate(env, files, current, 'write')).path, 0o755);
    await folderAt(env, files, current, 'write');
  }
}
