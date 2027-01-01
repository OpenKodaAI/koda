import { createHash } from 'node:crypto';
import { isKodaError, KodaError } from '../../kernel';
import type { Workspace } from '../ports';
import { rulesOf } from './paths';

/** What is held of a file at once. */
const PART = 1 << 20;

async function digest(ws: Workspace, path: string, size: number) {
  const hash = createHash('sha256');
  for (let offset = 0; offset < size;) {
    const part = await ws.readFile(path, { offset, length: PART });
    if (part.byteLength === 0) break;
    hash.update(part);
    offset += part.byteLength;
  }
  return hash.digest('hex');
}

/**
 * `changedFileDigests` for the files of a host (L09 §5.15): its workspace resolves each path and
 * looks at the scope again.
 */
export async function* hostFileDigests(ws: Workspace, paths: readonly string[], walk: boolean) {
  const pending = [...paths];
  let failed = false;
  while (pending.length) {
    const path = pending.pop();
    if (path === undefined) continue;
    try {
      const stat = await ws.lstat(path);
      if (stat?.kind === 'file') yield { path, sha256: await digest(ws, path, stat.size) };
      else if (walk && stat?.kind === 'dir')
        for (const name of await ws.readNames(path)) pending.push(rulesOf(path).join(path, name));
    } catch (error) {
      if (isKodaError(error) && error.code.startsWith('guardrail.')) continue;
      if (!isKodaError(error) || error.code !== 'fs.not_found') failed = true;
    }
  }
  if (failed) throw new KodaError('guardrail.scope_race');
}
