import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import Database from 'better-sqlite3';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { RESTORE_REQUEST_FILE } from '@koda/contracts/restore-request';
import { openTestCore } from '../api/testing';
import { tempDir, testKernel } from '../kernel/testing';
import { storageLayout } from './layout';

/** One kernel across "restarts": ids and time continue as they would on a real machine. */
let kernel: ReturnType<typeof testKernel>;
let data: ReturnType<typeof tempDir>;

const boot = () => openTestCore({}, data.path, { ports: { clock: kernel.clock, ids: kernel.ids } });

function meta(key: string): unknown {
  const conn = new Database(join(data.path, 'koda.db'), { readonly: true });
  try {
    const row = conn.prepare('select value from kernel_meta where key = ?').pluck().get(key);
    return typeof row === 'string' ? JSON.parse(row) : row;
  } finally {
    conn.close();
  }
}

/** A manual backup with theme `dark`, then the live database changed to `light`. */
function backupThenChange(): void {
  const a = boot();
  a.core.settings.set('theme', 'dark', 'system');
  a.close();
  const layout = storageLayout(data.path);
  const conn = new Database(layout.db);
  mkdirSync(layout.manual, { recursive: true });
  conn.prepare('VACUUM INTO ?').run(join(layout.manual, 'manual-20260101T000000000Z.db'));
  conn.close();
  kernel.clock.advance(60_000);
  const b = boot();
  b.core.settings.set('theme', 'light', 'system');
  b.core.db.conn
    .prepare(
      "INSERT INTO mcp_runtimes VALUES('node','22','/private/mcp-runtime',printf('%064x',0),22,0,0,null)",
    )
    .run();
  b.close();
}

const request = (body: unknown) =>
  writeFileSync(join(data.path, RESTORE_REQUEST_FILE), JSON.stringify(body));

beforeEach(() => {
  kernel = testKernel();
  data = tempDir();
});
afterEach(() => data.cleanup());

describe('"Restore backup" from the failed-start dialog (L01 §4.1, §6; L02 §4.4)', () => {
  it('a request boots the newest backup, keeps the replaced database and is consumed', () => {
    backupThenChange();
    const instance = meta('instance.id');
    const epoch = meta('data.epoch');
    request({ op: 'restore-latest', requestedAt: '2026-12-11T10:00:00.000Z' });
    const c = boot();
    expect(c.core.settings.get('theme')).toBe('dark');
    c.close();
    expect(existsSync(join(data.path, RESTORE_REQUEST_FILE))).toBe(false);
    expect(existsSync(storageLayout(data.path).replaceMarker)).toBe(false);
    // Sealed as a restore: same installation, new data epoch.
    expect(meta('instance.id')).toBe(instance);
    expect(meta('data.epoch')).not.toBe(epoch);
    const kept = readdirSync(storageLayout(data.path).manual).filter((name) =>
      /^pre-restore-.*\.db$/.test(name),
    );
    expect(kept).toHaveLength(1);
    for (const file of readdirSync(storageLayout(data.path).manual)) {
      expect(
        readFileSync(join(storageLayout(data.path).manual, file)).includes('/private/mcp-runtime'),
      ).toBe(false);
    }
    // The next boot without a request keeps the restored data; a second request picks the same
    // backup again, never the pre-restore copy of the data it replaced.
    const d = boot();
    expect(d.core.settings.get('theme')).toBe('dark');
    d.close();
    kernel.clock.advance(60_000);
    request({ op: 'restore-latest', requestedAt: '2026-12-11T10:05:00.000Z' });
    const e = boot();
    expect(e.core.settings.get('theme')).toBe('dark');
    e.close();
  });

  it('an invalid request, or one with no usable backup, is dropped and the boot goes on', () => {
    const a = boot();
    a.core.settings.set('theme', 'light', 'system');
    a.close();
    request({ op: 'restore-everything' });
    const b = boot();
    expect(b.core.settings.get('theme')).toBe('light');
    b.close();
    expect(existsSync(join(data.path, RESTORE_REQUEST_FILE))).toBe(false);
    request({ op: 'restore-latest', requestedAt: '2026-12-11T10:00:00.000Z' });
    const c = boot();
    expect(c.core.settings.get('theme')).toBe('light');
    c.close();
    expect(existsSync(join(data.path, RESTORE_REQUEST_FILE))).toBe(false);
  });
});
