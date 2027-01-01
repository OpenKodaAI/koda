import { constants, promises as fs } from 'node:fs';
import { join, relative } from 'node:path';
import { isKodaError, KodaError } from '../../kernel';
import { fingerprintOf } from '../fingerprint';
import type { ScopeGuard } from '../ports';
import { lstatOrNull, openVerified, scopeRace, withDir, type FsEnv } from './verified';

const READ = constants.O_RDONLY | (constants.O_NONBLOCK ?? 0);

async function digest(env: FsEnv, path: string) {
  const file = await openVerified(env, path, 'read', READ);
  try {
    if (relative(path, file.real) !== '') throw scopeRace(path);
    return { path: file.real, sha256: await fingerprintOf(file.fh) };
  } finally {
    await file.fh.close();
  }
}

/**
 * L09 §5.15. A whole-directory rename also carries ignored and hidden files. Shell scans
 * already supply individual regular files, so a replacement directory is never descended.
 */
export async function* changedFileDigests(
  paths: readonly string[],
  guard: ScopeGuard,
  walk: boolean,
) {
  const env: FsEnv = { guard, platform: process.platform, procRoot: '/proc' };
  const pending = [...paths];
  let failed = false;
  while (pending.length) {
    const path = pending.pop();
    if (!path || guard(path, 'read') !== 'ok') continue;
    try {
      const stat = await lstatOrNull(path);
      if (stat?.isFile()) yield await digest(env, path);
      else if (walk && stat?.isDirectory()) {
        await withDir(env, path, 'read', async (dir) => {
          if (relative(path, dir.real) !== '') throw scopeRace(path);
          for (const name of await fs.readdir(dir.ref)) pending.push(join(dir.real, name));
        });
      }
    } catch (error) {
      // A vanished file has no content to mark. A race or unreadable file must not suppress
      // marks on the rest of the batch or report a fully verified change.
      if (!isKodaError(error) || error.code !== 'fs.not_found') failed = true;
    }
  }
  if (failed) throw new KodaError('guardrail.scope_race');
}
