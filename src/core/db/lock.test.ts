import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, rmSync } from 'node:fs';
import { createRequire } from 'node:module';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { dataDirLayout, ensureDataDir, type DataDirLayout } from '../kernel';
import { tempDir } from '../kernel/testing';
import { acquireDataDirLock, type LockInfo } from './lock';

let dir: ReturnType<typeof tempDir>;
let layout: DataDirLayout;
const info: LockInfo = {
  pid: process.pid,
  startedAt: 'now',
  kind: 'headless',
  coreVersion: 't',
  devAttach: false,
};

beforeEach(() => {
  dir = tempDir();
  layout = dataDirLayout(dir.path);
  ensureDataDir(layout);
});
afterEach(() => dir.cleanup());

/** Tries the lock from a separate OS process (POSIX locks are per process). */
function tryLockInChild(): string {
  const sqlite = createRequire(import.meta.url).resolve('better-sqlite3');
  const script = `
    const Database = require(${JSON.stringify(sqlite)});
    const db = new Database(${JSON.stringify(layout.lock)});
    db.pragma('busy_timeout = 0'); db.pragma('locking_mode = EXCLUSIVE');
    try { db.exec('BEGIN EXCLUSIVE'); process.stdout.write('acquired'); }
    catch (e) { process.stdout.write(e.code); }`;
  return spawnSync(process.execPath, ['-e', script], { encoding: 'utf8' }).stdout;
}

describe('data-dir lock', () => {
  it('R5778: a start that cannot write who it is lets go of the directory', () => {
    mkdirSync(layout.lockInfo);
    expect(() => acquireDataDirLock(layout, info)).toThrow(/EISDIR|EPERM/);
    expect(tryLockInChild()).toBe('acquired');
    rmSync(layout.lockInfo, { recursive: true });
    acquireDataDirLock(layout, info).release();
  });

  it('R5780: an end that cannot take its note away still lets go of the directory', () => {
    const lock = acquireDataDirLock(layout, info);
    rmSync(layout.lockInfo);
    mkdirSync(layout.lockInfo);
    lock.release();
    expect(tryLockInChild()).toBe('acquired');
    rmSync(layout.lockInfo, { recursive: true });
  });

  it('lets one owner hold the directory and refuses a second one with its pid and kind', () => {
    const lock = acquireDataDirLock(layout, info);
    expect(JSON.parse(readFileSync(layout.lockInfo, 'utf8'))).toEqual(info);
    expect(() => acquireDataDirLock(layout, { ...info, kind: 'desktop' })).toThrow(
      expect.objectContaining({
        code: 'core.datadir_locked',
        messageRef: { key: 'core.datadir_locked', params: { pid: process.pid, kind: 'headless' } },
      }),
    );
    expect(tryLockInChild()).toBe('SQLITE_BUSY');
    lock.release();
    expect(existsSync(layout.lockInfo)).toBe(false);
    expect(tryLockInChild()).toBe('acquired');
    acquireDataDirLock(layout, info).release();
  });

  it('is released by the OS when the holder dies (L01 §10.3)', () => {
    expect(tryLockInChild()).toBe('acquired');
    const lock = acquireDataDirLock(layout, info);
    lock.release();
  });
});
