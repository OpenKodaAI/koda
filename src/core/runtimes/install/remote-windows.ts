import { win32 } from 'node:path';
import type { Executable } from './ports';
import { HOME_PLACES, WINDOWS_PLACES } from './places';
import { npmShim } from './shim';

/** The agent CLIs of a Windows host (L24b §5.31), found as on a Windows desktop (L05 §5.4). */

/** What a Windows host does for the discovery. Each function rejects with `host.offline`. */
export interface RemoteWindows {
  /** The first of these names in the search path of the user, or else in one of the folders. */
  find(names: readonly string[], folders: readonly string[]): Promise<string | null>;
  /** The file behind a path, by the name that the disk gives it. Null when there is none. */
  file(path: string): Promise<Executable | null>;
  read(path: string, bytes: number): Promise<Buffer>;
  folder(path: string): Promise<unknown>;
  erase(path: string): Promise<unknown>;
  sweep(folder: string, keep: readonly string[]): Promise<unknown>;
}

/** Where installers put a CLI. The host knows its own variables. */
const PLACES = [
  ...HOME_PLACES.map((place) => `%USERPROFILE%\\${place.replaceAll('/', '\\')}`),
  ...WINDOWS_PLACES.map(([name, place]) => `%${name}%\\${place}`),
];
/** One byte more than a shim of npm may have. */
const SHIM_BYTES = 4097;
const isExe = (path: string) => /\.exe$/i.test(path);

export async function findOnWindows(
  host: RemoteWindows,
  command: string,
  isOwn: (path: string) => boolean,
): Promise<Executable | 'none' | 'blocked'> {
  const accept = async (path: string | null) => {
    const file = path === null ? null : await host.file(path);
    return file && isOwn(file.path) ? 'blocked' : file;
  };
  const search = async (...names: string[]) => accept(await host.find(names, PLACES));

  const found = win32.isAbsolute(command)
    ? await accept(command)
    : await (isExe(command) ? search(command) : search(`${command}.exe`, `${command}.cmd`));
  if (found === null) return 'none';
  if (found === 'blocked' || isExe(found.path)) return found;
  // An npm shim is replaced by what it names, never run (R4064).
  if (!/\.cmd$/i.test(found.path)) return 'blocked';
  const shim = npmShim(found.path, await host.read(found.path, SHIM_BYTES), win32);
  const target = shim && (await accept(shim.target));
  if (!shim || !target || target === 'blocked') return 'blocked';
  const node = shim.node && ((await accept(shim.node)) ?? (await search('node.exe')));
  const program = shim.node === null ? target : node;
  if (!program || program === 'blocked' || !isExe(program.path)) return 'blocked';
  return {
    path: found.path,
    stamp: [...new Set([found, program, target])].map((part) => part.stamp).join('/'),
    launch: program === target ? [target.path] : [program.path, ...shim.args, target.path],
  };
}
