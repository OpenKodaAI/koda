import { posix, win32 } from 'node:path';
import type { HostServices } from '@koda/contracts/rpc/connection-service';
import { isKodaError, KodaError } from '../kernel';
import type { HostDriver, HostEntry } from './ports';
import { isWindowsPath } from './windows/places';

type Folders = Awaited<
  ReturnType<NonNullable<NonNullable<HostServices['hosts']>['browse']>>
>['entries'];

const LIMIT = 5_000;
/** Links that are followed at the same time, to see which of them lead to a folder. */
const AT_ONCE = 16;

const byName = (a: { name: string }, b: { name: string }) => (a.name < b.name ? -1 : 1);

/** `hosts.browse`: the folders in one folder, for the choice of a working folder (L24b §3.1). */
export async function browseHost(
  driver: Pick<HostDriver, 'files' | 'home'>,
  path: string,
): Promise<{ entries: Folders; truncated: boolean }> {
  const { files, home } = driver;
  const rules = isWindowsPath(home) ? win32 : posix;
  const asked = path === '~' || /^~[/\\]/.test(path) ? home + path.slice(1) : path;
  let folder: string;
  let found: HostEntry[];
  try {
    folder = await files.realpath(rules.resolve(home, asked));
    found = await files.list(folder);
  } catch (error) {
    // Nothing there, no folder or no right to look: the same choice is left to the user.
    if (isKodaError(error)) throw error;
    throw new KodaError('host.path_denied');
  }
  const links = found.filter(({ kind }) => kind === 'symlink').sort(byName);
  const folders: Folders = found
    .filter(({ kind }) => kind === 'dir')
    .map(({ name }) => ({ name, kind: 'dir' }));
  for (let at = 0; at < links.length && folders.length <= LIMIT; at += AT_ONCE)
    await Promise.all(
      links.slice(at, at + AT_ONCE).map(async ({ name }) => {
        const to = await files.stat(rules.join(folder, name)).catch((error: unknown) => {
          if (isKodaError(error)) throw error;
          return null;
        });
        if (to?.kind === 'dir') folders.push({ name, kind: 'link' });
      }),
    );
  return {
    entries: folders.sort(byName).slice(0, LIMIT),
    truncated: folders.length > LIMIT,
  };
}
