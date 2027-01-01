import { isAbsolute, relative } from 'node:path';

/** `APPIMAGE` and `APPDIR`, which the start program of an AppImage sets. */
export type AppImageEnv = Readonly<Record<string, string | undefined>>;

/**
 * The AppImage that is this app, when the program that runs lies inside it. Another AppImage that
 * started Koda, such as an editor with a terminal, leaves its own `APPIMAGE` in the environment, and
 * that file is not ours: not to replace, and not to start at login.
 */
export function ownAppImage(env: AppImageEnv, execPath: string): string | undefined {
  const { APPIMAGE: file, APPDIR: folder } = env;
  if (!file || !folder || !isAbsolute(file) || !isAbsolute(folder)) return undefined;
  const inside = relative(folder, execPath);
  return inside !== '' && !inside.startsWith('..') && !isAbsolute(inside) ? file : undefined;
}
