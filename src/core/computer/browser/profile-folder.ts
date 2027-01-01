import { lstatSync } from 'node:fs';
import { chmod, lstat, mkdir, readdir, rename, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { isId } from '@koda/contracts/ids';
import { KodaError } from '../../kernel';

/**
 * The folders `browser-profiles/<id>` (L23 §2.1, R4492). The path comes from the id alone. A link
 * in the place of a folder is refused, because Chromium would write the sign-ins behind it.
 */
export interface ProfileFolders {
  path(profileId: string): string;
  /** A real folder that only the person can read. It is made when it is absent. */
  prepare(profileId: string): Promise<string>;
  exists(profileId: string): boolean;
  /** Moves the folder away first, so that half a profile never stays under its name. */
  remove(profileId: string): Promise<void>;
  sizeOf(profileId: string): Promise<number>;
  /** Removes what an interrupted `remove` left. */
  sweep(): Promise<void>;
}

const DELETED = '.deleted';
const REMOVE = { recursive: true, force: true, maxRetries: 5, retryDelay: 100 } as const;

const unsafe = () => new KodaError('core.internal', { detail: 'not a profile folder' });

async function ownFolder(path: string) {
  await mkdir(path, { recursive: true, mode: 0o700 });
  if (!(await lstat(path)).isDirectory()) throw unsafe();
  await chmod(path, 0o700);
}

async function measure(path: string): Promise<number> {
  let total = 0;
  const pending = [path];
  for (let dir = pending.pop(); dir !== undefined; dir = pending.pop()) {
    for (const entry of await readdir(dir, { withFileTypes: true }).catch(() => [])) {
      const at = join(dir, entry.name);
      if (entry.isDirectory()) pending.push(at);
      else if (entry.isFile()) total += (await lstat(at).catch(() => ({ size: 0 }))).size;
    }
  }
  return total;
}

export function createProfileFolders(root: string): ProfileFolders {
  const path = (profileId: string) => {
    if (!isId('bpr', profileId)) throw unsafe();
    return join(root, profileId);
  };
  const isFolder = (profileId: string) =>
    lstatSync(path(profileId), { throwIfNoEntry: false })?.isDirectory() ?? false;
  return {
    path,
    exists: isFolder,
    async prepare(profileId) {
      const dir = path(profileId);
      await ownFolder(root);
      await ownFolder(dir);
      return dir;
    },
    async remove(profileId) {
      const dir = path(profileId);
      const gone = `${dir}${DELETED}`;
      await rm(gone, REMOVE);
      try {
        await rename(dir, gone);
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code === 'ENOENT') return;
        throw error;
      }
      await rm(gone, REMOVE);
    },
    sizeOf: (profileId) => (isFolder(profileId) ? measure(path(profileId)) : Promise.resolve(0)),
    async sweep() {
      for (const name of await readdir(root).catch(() => []))
        if (name.endsWith(DELETED)) await rm(join(root, name), REMOVE);
    },
  };
}
