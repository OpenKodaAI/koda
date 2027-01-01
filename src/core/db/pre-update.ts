import { closeSync, existsSync, fsyncSync, openSync, readdirSync, rmSync, statSync } from 'node:fs';
import { dirname, join } from 'node:path';
import Database from 'better-sqlite3';
import { PreUpdateBackupSchema } from '@koda/contracts/restore-request';
import { KodaError } from '../kernel';
import { backupCopy } from './backup-copy';
import type { Db } from './ports';

/** `kernel_meta`: the version that opened this database last. */
export const APP_VERSION_KEY = 'app.version';

/**
 * The version that this database was last open in. Undefined for a new one, and for one that a
 * restore or an import put here: its next migration is no update.
 */
export function versionBefore(
  db: Db,
  applied: readonly { app_version: string }[],
): string | undefined {
  const newest = applied.at(-1)?.app_version;
  if (newest === undefined) return undefined;
  const table = db.conn
    .prepare("select 1 from sqlite_schema where type = 'table' and name = 'kernel_meta'")
    .get();
  const raw: unknown = table
    ? db.conn.prepare('select value from kernel_meta where key = ?').pluck().get(APP_VERSION_KEY)
    : undefined;
  if (typeof raw !== 'string') return newest;
  try {
    const value: unknown = JSON.parse(raw);
    return typeof value === 'string' ? value : undefined;
  } catch {
    return newest;
  }
}

interface Step {
  from: string | undefined;
  to: string;
  applied: readonly { id: string; app_version: string }[];
}
/**
 * This is the first start of another version. An update that was cut after one of its migrations is
 * none: it has its copy already, from before the first of them.
 */
const isUpdate = ({ from, to, applied }: Step): boolean =>
  from !== undefined && from !== to && !applied.some((row) => row.app_version === to);

/**
 * The file for the copy before an update (L02 §5.8), or undefined when the ordinary copy before a
 * migration is the right one: no update, or a version that has no such name.
 */
export function preUpdatePath(args: Step & { dir: string; stamp: string }): string | undefined {
  if (!isUpdate(args) || hasCopyBeforeCut(args.dir, args)) return undefined;
  const name = `pre-update-${args.from}-${args.stamp}.db`;
  return PreUpdateBackupSchema.safeParse(name).success ? join(args.dir, name) : undefined;
}

const STAMP = '-20260101T000000000Z.db'.length;

function headOf(path: string): string | undefined {
  let copy: Database.Database | undefined;
  try {
    copy = new Database(path, { readonly: true, fileMustExist: true });
    const head: unknown = copy.prepare('select max(id) from schema_migrations').pluck().get();
    return typeof head === 'string' ? head : undefined;
  } catch {
    return undefined;
  } finally {
    copy?.close();
  }
}

/**
 * A version between this one and `from` began its migrations and never finished a start. The copy
 * that it made is the only one that `from` can open (R5717).
 */
export function hasCopyBeforeCut(dir: string, { from, applied }: Step): boolean {
  const head = applied.at(-1)?.id;
  if (from === undefined || head === undefined || !existsSync(dir)) return false;
  return readdirSync(dir).some((name) => {
    if (name.slice(0, -STAMP) !== `pre-update-${from}`) return false;
    if (!PreUpdateBackupSchema.safeParse(name).success) return false;
    const held = headOf(join(dir, name));
    return held !== undefined && held < head;
  });
}

/** Before an update, the copies of attempts that failed go: they hold the same data as `made`. */
export function dropEarlierAttempts(dir: string, made: string): void {
  for (const name of preUpdates(dir))
    if (name !== made && name.slice(0, -STAMP) === made.slice(0, -STAMP))
      rmSync(join(dir, name), { force: true });
}

/**
 * After an update one copy stays, the one from before it: that of version `from`. The time in a name
 * is what the clock said, and the clock can have gone back since an earlier update (R5748).
 */
export function keepOnePreUpdate(dir: string, from: string | undefined): void {
  const names = preUpdates(dir);
  const own = names.filter((name) => name.slice(0, -STAMP) === `pre-update-${from}`);
  const stays = own.at(-1) ?? names.at(-1);
  for (const name of names) if (name !== stays) rmSync(join(dir, name), { force: true });
}

/** From the oldest to the newest name. */
function preUpdates(dir: string): string[] {
  if (!existsSync(dir)) return [];
  return readdirSync(dir)
    .filter((name) => PreUpdateBackupSchema.safeParse(name).success)
    .sort((a, b) => a.slice(-STAMP).localeCompare(b.slice(-STAMP)));
}

/**
 * An update that changes nothing in the database needs no copy: the version before it opens the data
 * as they are. The copy of the update before that one goes, or "Go back" would offer it (R5710).
 */
export function dropPreUpdatesOfAnother(dir: string, step: Step): void {
  if (!isUpdate(step) || !existsSync(dir) || hasCopyBeforeCut(dir, step)) return;
  for (const name of readdirSync(dir))
    if (PreUpdateBackupSchema.safeParse(name).success) rmSync(join(dir, name), { force: true });
}

function sync(path: string): void {
  // A folder cannot be opened for this on Windows.
  if (process.platform === 'win32' && statSync(path).isDirectory()) return;
  const fd = openSync(path, process.platform === 'win32' ? 'r+' : 'r');
  try {
    fsyncSync(fd);
  } finally {
    closeSync(fd);
  }
}

/** A copy that is on the disk when this returns: what comes next changes the original. */
export function durableCopy(db: Db, path: string): void {
  try {
    backupCopy(db.conn, path);
    sync(path);
    sync(dirname(path));
  } catch (error) {
    rmSync(path, { force: true });
    const { code } = error as { code?: unknown };
    if (code === 'SQLITE_FULL' || code === 'ENOSPC') throw new KodaError('storage.disk_full');
    throw error;
  }
}
