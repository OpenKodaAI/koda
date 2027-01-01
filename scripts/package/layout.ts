/** Where the parts of a packed app are on each system. */
import { join } from 'node:path';
import type { Platform } from './binaries.ts';
import type { Layout } from './prune.ts';

export interface PackedApp extends Layout {
  /** The file that a person starts, and that has the fuses. */
  program: string;
}

/** The names in `electron-builder.config.ts`. The second one is the program on Linux. */
export const NAMES = { product: 'Koda', executable: 'koda' } as const;

/** `folder` is `appOutDir` of electron-builder, such as `release/linux-unpacked`. */
export function packedApp(folder: string, platform: Platform): PackedApp {
  if (platform === 'darwin') {
    const app = join(folder, `${NAMES.product}.app`);
    return {
      app,
      resources: join(app, 'Contents/Resources'),
      program: join(app, 'Contents/MacOS', NAMES.product),
    };
  }
  const program = platform === 'win32' ? `${NAMES.product}.exe` : NAMES.executable;
  return { app: folder, resources: join(folder, 'resources'), program: join(folder, program) };
}

/** The folder that electron-builder makes for a target. */
export function folderOf(platform: Platform, arch: string): string {
  const os = platform === 'win32' ? 'win' : platform === 'darwin' ? 'mac' : 'linux';
  if (platform === 'darwin') return arch === 'x64' ? os : `${os}-${arch}`;
  return arch === 'x64' ? `${os}-unpacked` : `${os}-${arch}-unpacked`;
}
