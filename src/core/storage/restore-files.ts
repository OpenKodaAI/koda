import { copyFileSync, existsSync, mkdirSync, renameSync, rmSync } from 'node:fs';
import { dirname } from 'node:path';
import Database from 'better-sqlite3';
import { backupCopy } from '../db';
import { fsyncDir } from './blob-files';
import type { StorageLayout } from './layout';

/** A failed-start restore can have an unreadable or older current database. */
export function readAvailable<T>(
  path: string,
  read: (conn: Database.Database) => T,
): T | undefined {
  if (!existsSync(path)) return undefined;
  let conn: Database.Database | undefined;
  try {
    conn = new Database(path, { readonly: true, fileMustExist: true });
    conn.pragma('trusted_schema = OFF');
    return read(conn);
  } catch {
    return undefined;
  } finally {
    conn?.close();
  }
}

export function readInstanceId(conn: Database.Database): string | undefined {
  const raw = conn.prepare("select value from kernel_meta where key = 'instance.id'").pluck().get();
  const value: unknown = typeof raw === 'string' ? JSON.parse(raw) : undefined;
  return typeof value === 'string' && value.length > 0 ? value : undefined;
}

/**
 * Keeps the database that a restore replaces as `target`. Only an unreadable one requires a
 * forensic copy including its WAL. The file has its name only when it is whole.
 */
export function keepCurrent(layout: StorageLayout, target: string): void {
  if (!existsSync(layout.db)) return;
  const folder = dirname(target);
  mkdirSync(folder, { recursive: true, mode: 0o700 });
  const readable = readAvailable(
    layout.db,
    (conn) => conn.pragma('quick_check', { simple: true }) === 'ok',
  );
  if (readable) {
    const conn = new Database(layout.db, { readonly: true, fileMustExist: true });
    try {
      conn.pragma('trusted_schema=OFF');
      backupCopy(conn, target);
    } finally {
      conn.close();
    }
    fsyncDir(folder);
    return;
  }
  const part = `${target}.part`;
  try {
    if (existsSync(`${layout.db}-wal`)) copyFileSync(`${layout.db}-wal`, `${target}-wal`);
    copyFileSync(layout.db, part);
    renameSync(part, target);
  } finally {
    rmSync(part, { force: true });
  }
  fsyncDir(folder);
}
