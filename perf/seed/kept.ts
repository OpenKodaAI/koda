import {
  closeSync,
  constants,
  cpSync,
  existsSync,
  fsyncSync,
  mkdtempSync,
  openSync,
  readdirSync,
  realpathSync,
  rmSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import type { SeedSpec } from './spec';

/**
 * Where a built workspace is kept. This file imports nothing of the Core, so the measurements with
 * a window can use it.
 */

/** Change it with the content of a seed, so that a kept one is built again. */
const VERSION = 3;
const DAY = 86_400_000;
const CACHE = resolve(import.meta.dirname, '../../node_modules/.cache/koda-perf');

/**
 * The newest migration. An older workspace would be backed up and migrated by each measurement,
 * which is the start after an update and not the start of a day.
 */
function schema(): string {
  const files = readdirSync(resolve(import.meta.dirname, '../../src/core/db/migrations'));
  const ids = files.flatMap((name) => /^(\d{14})_\w+\.ts$/.exec(name)?.[1] ?? []);
  return ids.sort().at(-1) ?? 'none';
}

/** A seed ends at the start of a day (UTC), so a window with the real clock finds fresh rows. */
export const seedTime = (now: number): number => Math.floor(now / DAY) * DAY;

export function keptDir(spec: SeedSpec, now = Date.now()): string {
  const day = new Date(seedTime(now)).toISOString().slice(0, 10);
  return resolve(CACHE, `${spec.name}-v${String(VERSION)}-${schema()}-${day}`);
}

export function tempFolder(): string {
  return realpathSync(mkdtempSync(join(tmpdir(), 'koda-perf-')));
}

/** On Windows a file of a process that just ended can stay open for a moment. */
export const removeFolder = (path: string) =>
  rmSync(path, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });

/**
 * The system keeps a copy in its memory for a while. The first `fsync` of the app would write out all
 * of it, and a measurement would count the disk of the runner: seconds of the first quit (B23).
 */
function onDisk(dir: string): void {
  for (const entry of readdirSync(dir, { recursive: true, withFileTypes: true })) {
    if (!entry.isFile()) continue;
    const file = openSync(join(entry.parentPath, entry.name), 'r+');
    try {
      fsyncSync(file);
    } finally {
      closeSync(file);
    }
  }
}

/** A copy of a workspace that was built before. */
export function copyKept(spec: SeedSpec, now?: number) {
  const source = keptDir(spec, now);
  if (!existsSync(source)) throw new Error(`no ${spec.name} workspace: run \`pnpm perf:seed\``);
  const dir = tempFolder();
  cpSync(source, dir, { recursive: true, mode: constants.COPYFILE_FICLONE });
  onDisk(dir);
  return { dir, cleanup: () => removeFolder(dir) };
}
