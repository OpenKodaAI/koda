import { chmodSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import Database from 'better-sqlite3';
import { KodaError, type DataDirLayout } from '../kernel';

/** Informational lock file (L01 §2). The OS lock on `koda.lock` is the real lock. */
export interface LockInfo {
  pid: number;
  startedAt: string;
  kind: 'desktop' | 'headless';
  coreVersion: string;
  /** Set by `serve --listen`/`--dev-attach` once the listener is up (L01 §2, §5.13). */
  listen?: { host: string; port: number };
  /** True only while a dev-attach listener serves this directory (L01 §5.13). */
  devAttach: boolean;
}

export interface DataDirLock {
  release(): void;
}

function readLockInfo(file: string): Partial<LockInfo> {
  try {
    return JSON.parse(readFileSync(file, 'utf8')) as Partial<LockInfo>;
  } catch {
    return {};
  }
}

/**
 * Single-owner lock of a data directory (L01 §4.3): an SQLite file held with
 * `locking_mode=EXCLUSIVE` inside an open `BEGIN EXCLUSIVE`. The OS releases it when the process
 * dies, so there is no stale-lock detection. Fails with `core.datadir_locked { pid, kind }`.
 */
export function acquireDataDirLock(layout: DataDirLayout, info: LockInfo): DataDirLock {
  const conn = new Database(layout.lock);
  if (process.platform !== 'win32') chmodSync(layout.lock, 0o600);
  conn.pragma('busy_timeout = 0');
  conn.pragma('locking_mode = EXCLUSIVE');
  try {
    conn.exec('BEGIN EXCLUSIVE');
  } catch (error) {
    conn.close();
    if ((error as { code?: string }).code !== 'SQLITE_BUSY') throw error;
    const holder = readLockInfo(layout.lockInfo);
    throw new KodaError('core.datadir_locked', {
      params: { pid: holder.pid ?? -1, kind: holder.kind ?? 'unknown' },
    });
  }
  try {
    writeFileSync(layout.lockInfo, JSON.stringify(info), { mode: 0o600 });
  } catch (error) {
    // The start fails, and the next one in this process must not find the folder taken (R5778).
    conn.close();
    throw error;
  }

  let released = false;
  return {
    release() {
      if (released) return;
      released = true;
      try {
        rmSync(layout.lockInfo, { force: true });
      } catch {
        // The note only informs, and the next owner writes it again (R5780).
      } finally {
        if (conn.inTransaction) conn.exec('ROLLBACK');
        conn.close();
      }
    },
  };
}
