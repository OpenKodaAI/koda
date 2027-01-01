import {
  copyFileSync,
  existsSync,
  readFileSync,
  renameSync,
  rmSync,
  writeFileSync,
  openSync,
  fsyncSync,
  closeSync,
} from 'node:fs';
import Database from 'better-sqlite3';
import * as z from 'zod';
import type { WipeStepResult } from '@koda/contracts/entities/storage';
import { WipeStepResultSchema } from '@koda/contracts/entities/storage';
import { KodaError } from '../kernel';
import { fsyncDir } from './blob-files';
import { deleteDataDirEntries } from './wipe-paths';
import type { StorageLayout } from './layout';

/**
 * Database replacement (L02 §4.4) for restore and import. `koda.db.next` is staged, checked,
 * sanitized and sealed while the current database stays open; the commit point is the replace
 * marker, written atomically. The rename itself runs at the next boot, before the database opens
 * (`applyPendingReplacement`), because the Core's writer connection and its prepared statements
 * cannot be closed under the running modules (M1: the Core restarts right after). A crash before
 * the marker boots the old database and deletes `koda.db.next`; after it, the new one.
 */

/**
 * `{ op: 'swap' }`, or `{ op: 'wipe', phase, results }`: a wipe writes `started` before its first
 * step and `done` with its results after the last (L02 §5.11 M1).
 */
export type ReplaceMarker =
  { op: 'swap' } | { op: 'wipe'; phase: 'started' | 'done'; results: WipeStepResult[] };

const OpSchema = z.object({ op: z.enum(['swap', 'wipe']) });
const WipeFieldsSchema = z.object({
  // No phase: a marker of the first M1 format, written once the wipe was done.
  phase: z.enum(['started', 'done']).default('done').catch('started'),
  results: z.array(z.unknown()).max(1_024).catch([]),
});
/** Rows kept from a marker (the `storage.wiped` payload holds at most 256). */
const MARKER_RESULTS_MAX = 256;

function fsyncFile(path: string): void {
  const fd = openSync(path, 'r+');
  try {
    fsyncSync(fd);
  } finally {
    closeSync(fd);
  }
}

/** Writes `marker` atomically (temp + fsync + rename + directory fsync). `storage.disk_full`. */
export function writeMarker(layout: StorageLayout, marker: ReplaceMarker): void {
  const tmp = `${layout.replaceMarker}.tmp`;
  try {
    writeFileSync(tmp, JSON.stringify(marker), { mode: 0o600 });
    fsyncFile(tmp);
    renameSync(tmp, layout.replaceMarker);
  } catch (error) {
    rmSync(tmp, { force: true });
    if ((error as { code?: unknown }).code === 'ENOSPC') throw new KodaError('storage.disk_full');
    throw error;
  }
  fsyncDir(layout.root);
}

/**
 * The marker on disk. `op` decides alone: a wipe marker whose other fields are damaged is still a
 * wipe (its phase read as `started`, bad result rows dropped), never a silent no-op.
 */
function readMarker(layout: StorageLayout): ReplaceMarker | undefined {
  if (!existsSync(layout.replaceMarker)) return undefined;
  let raw: unknown;
  try {
    raw = JSON.parse(readFileSync(layout.replaceMarker, 'utf8'));
  } catch {
    return undefined;
  }
  const op = OpSchema.safeParse(raw);
  if (!op.success) return undefined;
  if (op.data.op === 'swap') return { op: 'swap' };
  const fields = WipeFieldsSchema.parse(raw);
  const results = fields.results
    .flatMap((row) => {
      const parsed = WipeStepResultSchema.safeParse(row);
      return parsed.success ? [parsed.data] : [];
    })
    .slice(0, MARKER_RESULTS_MAX);
  return { op: 'wipe', phase: fields.phase, results };
}

function removeDbFiles(layout: StorageLayout): void {
  for (const suffix of ['-wal', '-shm']) rmSync(layout.db + suffix, { force: true });
}

/**
 * Boot step, before the database opens (L02 §4.4 `swapping`, `any`): completes a committed swap
 * or a wipe, deletes an uncommitted `koda.db.next`. Returns the wipe's results so the fresh
 * database can record `storage.wiped`, or `undefined`.
 */
export function applyPendingReplacement(
  layout: StorageLayout,
  mcpRoot?: () => string,
): WipeStepResult[] | undefined {
  rmSync(`${layout.replaceMarker}.tmp`, { force: true });
  const marker = readMarker(layout);
  let wiped: WipeStepResult[] | undefined;
  if (marker?.op === 'swap' && existsSync(layout.next)) {
    removeDbFiles(layout);
    renameSync(layout.next, layout.db);
    fsyncDir(layout.root);
  } else if (marker?.op === 'wipe') {
    wiped = marker.results;
    if (marker.phase === 'started') {
      // The wipe was cut short: finish its deletions (step 7) before the database goes.
      wiped = [
        ...wiped,
        { step: 'wipe', target: 'interrupted', ok: false, errorKey: 'storage.wipe.interrupted' },
        ...deleteDataDirEntries(layout.root, mcpRoot).filter((r) => !r.ok),
      ];
    }
    removeDbFiles(layout);
    rmSync(layout.db, { force: true });
  }
  for (const suffix of ['', '-wal', '-shm', '-journal']) {
    rmSync(layout.next + suffix, { force: true });
  }
  rmSync(layout.replaceMarker, { force: true });
  fsyncDir(layout.root);
  return wiped;
}

/** Copies `source` to `koda.db.next`, fsyncs it and checks it (`db.corrupt` on failure). */
export function stageNext(layout: StorageLayout, source: string): void {
  rmSync(layout.next, { force: true });
  copyFileSync(source, layout.next);
  fsyncFile(layout.next);
  const problem = problemOf(layout.next);
  if (problem === undefined) return;
  // Only now: Windows does not delete a file that is open.
  rmSync(layout.next, { force: true });
  throw new KodaError('db.corrupt', { detail: problem });
}

function problemOf(path: string): string | undefined {
  const conn = new Database(path, { fileMustExist: true });
  try {
    conn.pragma('trusted_schema = OFF');
    const whole = conn.pragma('integrity_check', { simple: true }) === 'ok';
    return whole ? undefined : 'staged database';
  } catch {
    return 'staged database unreadable';
  } finally {
    conn.close();
  }
}
