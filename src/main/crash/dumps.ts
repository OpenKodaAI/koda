import { readdir, rm, stat } from 'node:fs/promises';
import { basename, dirname, join } from 'node:path';
import { REPORT_MAX_AGE_MS } from './outbox';

export interface Dump {
  file: string;
  /** Unix milliseconds. */
  at: number;
}

/** Crashpad has a folder for each step of a report on macOS and Linux, and one for all on Windows. */
const FOLDERS = ['new', 'pending', 'completed', 'reports'];

/** The minidumps of Crashpad, the oldest first. A link is none. */
export async function listDumps(crashpad: string): Promise<Dump[]> {
  const found = await Promise.all(
    FOLDERS.map(async (folder) => {
      const dir = join(crashpad, folder);
      const entries = await readdir(dir, { withFileTypes: true }).catch(() => []);
      return entries
        .filter((entry) => entry.isFile() && entry.name.endsWith('.dmp'))
        .map((entry) => join(dir, entry.name));
    }),
  );
  const dumps = await Promise.all(
    found.flat().map(async (file) => {
      const info = await stat(file).catch(() => undefined);
      return info ? [{ file, at: info.mtimeMs }] : [];
    }),
  );
  return dumps.flat().sort((a, b) => a.at - b.at);
}

/** Deletes the dumps of more than 30 days with what Crashpad keeps next to them (L29 §5.9.1). */
export async function deleteOldDumps(crashpad: string, now: number): Promise<number> {
  const old = (await listDumps(crashpad)).filter(({ at }) => at < now - REPORT_MAX_AGE_MS);
  await Promise.all(
    old.flatMap(({ file }) => {
      const id = basename(file, '.dmp');
      return [file, join(dirname(file), `${id}.meta`), join(crashpad, 'attachments', id)].map(
        (path) => rm(path, { recursive: true, force: true }).catch(() => undefined),
      );
    }),
  );
  return old.length;
}
