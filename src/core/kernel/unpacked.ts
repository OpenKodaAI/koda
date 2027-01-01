import { sep } from 'node:path';

/**
 * `…/app.asar/node_modules/…` becomes `…/app.asar.unpacked/node_modules/…` (`asarUnpack`). Electron
 * lets Node read inside the archive, but the system can neither start nor load a file from there.
 */
export function unpackedPath(path: string): string {
  return path.replace(`.asar${sep}`, `.asar.unpacked${sep}`);
}
