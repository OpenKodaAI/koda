import { posix } from 'node:path';

const { basename, dirname } = posix;

/**
 * Where the app that runs lies. macOS keeps a permission for an app at its place, so one on a disk
 * image, or one that macOS runs from a hidden copy, loses what the person gives it.
 */
export type Place = 'installed' | 'development' | 'image' | 'copy';

export interface Bundle {
  /** The `.app` folder. What the person drags, and nothing else is ever dragged. */
  path: string;
  /** As the lists of macOS show it. */
  name: string;
  place: Place;
}

export function bundleOf(system: {
  /** `app.getPath('exe')`: `<name>.app/Contents/MacOS/<name>`. */
  executable: string;
  packaged: boolean;
  writable(folder: string): boolean;
}): Bundle {
  const path = dirname(dirname(dirname(system.executable)));
  const bundle = { path, name: basename(path, '.app') };
  if (!system.packaged) return { ...bundle, place: 'development' };
  if (path.includes('/AppTranslocation/')) return { ...bundle, place: 'copy' };
  // An external disk is there too, and an app can live on it. Nobody can write on an image.
  if (path.startsWith('/Volumes/') && !system.writable(dirname(path)))
    return { ...bundle, place: 'image' };
  return { ...bundle, place: 'installed' };
}
