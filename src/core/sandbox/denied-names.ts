import { lstat, readdir } from 'node:fs/promises';
import { join } from 'node:path';
import type { LinkedFile } from './git-inventory';
import { missing, under } from './scan';

/**
 * The other names of denied files (L09 §5.9, R5345). The sandbox closes a file by its name, and a
 * hard link gives the same file another one, so those that a command could open are closed too.
 */

/** What the system keeps for itself. Looking into it would put a question on the screen. */
const PRIVATE_ON_MAC = /\/Library\/(?:Group )?Containers(?:\/|$)/;
const BATCH = 64;

/** A folder that this user cannot read, or one that is gone, has nothing to tell. */
function closed(error: unknown) {
  if (missing(error)) return;
  const code = error instanceof Error && 'code' in error ? error.code : '';
  if (code !== 'EACCES' && code !== 'EPERM' && code !== 'ENOTDIR') throw error;
}

/** The ones of `wanted` that have a name at or below these paths. Links are not followed. */
async function find(
  paths: readonly string[],
  wanted: ReadonlyMap<string, LinkedFile>,
  skip: (path: string) => boolean,
): Promise<Set<string>> {
  const found = new Set<string>();
  const stack: string[] = [];
  const look = async (path: string) => {
    const stat = await lstat(path, { bigint: true }).catch(closed);
    if (!stat) return;
    if (stat.isDirectory()) stack.push(path);
    const id = `${stat.dev}:${stat.ino}`;
    if (stat.isFile() && wanted.has(id)) found.add(id);
  };
  for (const path of paths) if (!skip(path)) await look(path);
  for (let dir = stack.pop(); dir !== undefined; dir = stack.pop()) {
    const entries = (await readdir(dir, { withFileTypes: true }).catch(closed)) ?? [];
    const files: string[] = [];
    for (const entry of entries) {
      const path = join(dir, entry.name);
      if (skip(path)) continue;
      if (entry.isDirectory()) stack.push(path);
      else if (!entry.isSymbolicLink()) files.push(path);
    }
    for (let i = 0; i < files.length; i += BATCH)
      await Promise.all(files.slice(i, i + BATCH).map(look));
  }
  return found;
}

/**
 * The folders that a command may write are walked once, for everything. A second walk, through the
 * denied folders, is only for files that have a name somewhere else. It is remembered per file until
 * the file gets another name, so a project whose packages are links into a store pays for it once.
 */
export function createDeniedNames(platform: NodeJS.Platform) {
  let list = '';
  const known = new Map<string, { changed: bigint; denied: boolean }>();

  return async (
    linked: ReadonlyMap<string, LinkedFile>,
    denied: readonly string[],
    roots: readonly string[],
  ): Promise<string[]> => {
    if (linked.size === 0) return [];
    // A folder of the command inside a denied one is open, as the profile says.
    const inside = roots.filter((root) => under(root, denied));
    const isDenied = (path: string) =>
      denied.some(
        (entry) =>
          under(path, [entry]) &&
          !inside.some((root) => under(path, [root]) && under(root, [entry])),
      );
    const now = JSON.stringify([denied, inside]);
    if (now !== list) known.clear();
    list = now;
    const unknown = new Map<string, LinkedFile>();
    const names: string[] = [];
    for (const [id, file] of linked) {
      const before = known.get(id);
      if (file.paths.some(isDenied)) names.push(...file.paths);
      else if (file.names === BigInt(file.paths.length)) continue;
      else if (before?.changed !== file.changed) unknown.set(id, file);
      else if (before.denied) names.push(...file.paths);
    }
    if (unknown.size > 0) {
      const skip = (path: string) =>
        inside.includes(path) || (platform === 'darwin' && PRIVATE_ON_MAC.test(path));
      const found = await find(denied, unknown, skip);
      for (const [id, file] of unknown) {
        known.set(id, { changed: file.changed, denied: found.has(id) });
        if (found.has(id)) names.push(...file.paths);
      }
    }
    return names.filter((path) => !isDenied(path));
  };
}
