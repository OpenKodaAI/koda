import { existsSync } from 'node:fs';
import { createRequire } from 'node:module';
import { join } from 'node:path';
import * as z from 'zod';
import type { SettingsSeen } from './settings-window';

export const GUIDE_FILE = join('addons', 'koda-guide.node');

const Coordinate = z.number().min(-100_000).max(100_000);
const Side = z.number().positive().max(100_000);
/** macOS counts from the top left corner in points, and so does Electron. */
const SeenSchema = z.strictObject({
  open: z.boolean(),
  box: z.strictObject({ x: Coordinate, y: Coordinate, width: Side, height: Side }).nullable(),
});

/** What `helpers/guide/main.c` exports. */
export interface GuideAddon {
  /** Where it is, for the process that asks `screen` anew. */
  file: string;
  /** The window of System Settings. It needs no permission, and reads no other window. */
  settings(): SettingsSeen | undefined;
  /** `CGPreflightScreenCaptureAccess`, which answers what was true when the process started. */
  screen(): boolean;
}

const load = createRequire(import.meta.url);

/** The addon of a package, or the one of `pnpm helpers` in a build of a developer. */
export function guideAddon(
  folders: readonly string[],
  platform: NodeJS.Platform,
  open: (file: string) => unknown = load,
): GuideAddon | undefined {
  if (platform !== 'darwin') return undefined;
  const file = folders
    .flatMap((folder) => [join(folder, GUIDE_FILE), join(folder, 'koda-guide.node')])
    .find((path) => existsSync(path));
  if (!file) return undefined;
  try {
    const addon = open(file) as { settings?: unknown; screen?: unknown };
    const { settings, screen } = addon;
    if (typeof settings !== 'function' || typeof screen !== 'function') return undefined;
    return {
      file,
      settings: () => SeenSchema.safeParse((settings as () => unknown)()).data,
      screen: () => (screen as () => unknown)() === true,
    };
  } catch {
    // Without it the guide stands at the edge of the screen, and the person says when it is done.
    return undefined;
  }
}
