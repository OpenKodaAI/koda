import { join } from 'node:path';
import Database from 'better-sqlite3';
import { afterEach, beforeEach, expect, it } from 'vitest';
import { migratedTestDb, type MigratedTestDb } from '../db/testing';
import { restoreSeal } from './restore';
import { deviceRig, peerOf } from './testing';

let t: MigratedTestDb;
beforeEach(() => {
  t = migratedTestDb();
});
afterEach(() => t.close());

async function scene() {
  const { devices, pair, start } = deviceRig(t);
  const kept = pair(peerOf(1)).id;
  const removed = pair(peerOf(2)).id;
  const lost = pair(peerOf(3)).id;
  start();
  const file = join(t.dir, 'backup.db');
  await t.db.conn.backup(file);
  devices.revoke(removed, 'local-desktop');
  t.db.write(({ conn }) => conn.prepare('delete from remote_devices where id = ?').run(lost));
  const next = new Database(file);
  const states = () =>
    Object.fromEntries(
      next.prepare<[], [string, string]>('select id, state from remote_devices').raw().all(),
    );
  return { kept, removed, lost, next, states };
}
const deps = { now: 5_000, eventId: () => t.ids.next('evt') };

it('revokes what was removed after the backup, and counts it before', async () => {
  const { kept, removed, lost, next, states } = await scene();
  expect(restoreSeal.countRestore(t.db.conn, next)).toBe(2);
  expect(states()[removed]).toBe('active');
  expect(restoreSeal.sealRestore(t.db.conn, next, deps)).toEqual({ revoked: 2 });
  expect(states()).toEqual({ [kept]: 'active', [removed]: 'revoked', [lost]: 'revoked' });
  expect(next.prepare('select count(*) from remote_pairings').pluck().get()).toBe(0);
  const told = next
    .prepare("select payload from events where name = 'remote.device_revoked'")
    .pluck()
    .all();
  expect(told.map((text) => JSON.parse(String(text)) as unknown)).toEqual(
    expect.arrayContaining([removed, lost].map((deviceId) => ({ deviceId, reason: 'restore' }))),
  );
  next.close();
});

it('L24 §5.13: what was taken from a device after the backup stays taken', async () => {
  const { kept, next } = await scene();
  const credential = Buffer.alloc(16, 1);
  const trust = (conn: Database.Database, values: unknown[]) =>
    conn
      .prepare(
        `update remote_devices set scopes = ?, expires_at = ?, confirm_on_device = ?,
           webauthn_cred_id = ?, webauthn_public_key = ?, webauthn_sign_count = ?,
           webauthn_window_until = 9000 where id = ?`,
      )
      .run(...values, kept);
  const all = JSON.stringify(['read', 'chat', 'approve', 'manage']);
  const read = () =>
    next
      .prepare(
        `select scopes, expires_at, confirm_on_device, webauthn_cred_id, webauthn_sign_count,
           webauthn_window_until from remote_devices where id = ?`,
      )
      .raw()
      .get(kept);
  const key = Buffer.alloc(32, 2);
  trust(next, [all, 90_000, 1, credential, key, 4]);
  t.db.write(({ conn }) => trust(conn, ['["read","chat"]', 80_000, 0, credential, key, 9]));
  restoreSeal.sealRestore(t.db.conn, next, deps);
  expect(read()).toEqual(['["read","chat"]', 80_000, 0, credential, 9, null]);

  // A device that got more since the backup goes back to what it had.
  t.db.write(({ conn }) => trust(conn, [all, 99_000, 1, credential, key, 9]));
  restoreSeal.sealRestore(t.db.conn, next, deps);
  expect(read()).toEqual(['["read","chat"]', 80_000, 0, credential, 9, null]);

  // The credential of a lost phone, removed or replaced after the backup, confirms nothing.
  for (const other of [null, Buffer.alloc(16, 7)]) {
    trust(next, [all, 90_000, 1, credential, key, 4]);
    t.db.write(({ conn }) => trust(conn, [all, 90_000, other ? 1 : 0, other, other && key, 0]));
    restoreSeal.sealRestore(t.db.conn, next, deps);
    expect(read()).toEqual([all, 90_000, 0, null, 0, null]);
  }
  next.close();
});

it('R4792: a row with another key or another origin is another device', async () => {
  for (const change of ['public_key = zeroblob(32)', "origin = 'https://evil.example'"]) {
    const { kept, removed, lost, next, states } = await scene();
    next.prepare(`update remote_devices set ${change} where id = ?`).run(kept);
    expect(restoreSeal.countRestore(t.db.conn, next)).toBe(3);
    expect(restoreSeal.sealRestore(t.db.conn, next, deps)).toEqual({ revoked: 3 });
    expect(states()).toEqual({ [kept]: 'revoked', [removed]: 'revoked', [lost]: 'revoked' });
    next.close();
    t.close();
    t = migratedTestDb();
  }
});

it('R4793: a restore brings back no push that the device gave up, moved or turned off', async () => {
  const { kept, next } = await scene();
  const put = (conn: Database.Database, endpoint: string, key = 1) =>
    conn
      .prepare(
        `insert or replace into remote_push_subscriptions (device_id, endpoint, p256dh, auth, created_at)
         values (?, ?, ?, ?, 1)`,
      )
      .run(kept, endpoint, Buffer.alloc(65, key), Buffer.alloc(16, key));
  const left = () =>
    next.prepare('select endpoint from remote_push_subscriptions').pluck().all() as string[];
  const old = 'https://push.example/old';
  const seal = () => restoreSeal.sealRestore(t.db.conn, next, deps);
  put(next, old);
  t.db.write(({ conn }) => put(conn, old));
  seal();
  expect(left()).toEqual([old]);
  t.db.write(({ conn }) => put(conn, 'https://push.example/new'));
  seal();
  expect(left()).toEqual([]);
  put(next, old);
  t.db.write(({ conn }) => put(conn, old, 2));
  seal();
  expect(left()).toEqual([]);
  put(next, old);
  t.db.write(({ conn }) => conn.prepare('delete from remote_push_subscriptions').run());
  seal();
  expect(left()).toEqual([]);

  const wants = next.prepare('select notifications from remote_devices where id = ?').pluck();
  expect(wants.get(kept)).toBe(1);
  t.db.write(({ conn }) => conn.prepare('update remote_devices set notifications = 0').run());
  seal();
  expect(wants.get(kept)).toBe(0);
  next.close();
});

it('revokes every device when the current database cannot be read', async () => {
  const { next, states } = await scene();
  const broken = new Database(':memory:');
  broken.close();
  expect(restoreSeal.countRestore(broken, next)).toBe(3);
  expect(restoreSeal.sealRestore(null, next, deps)).toEqual({ revoked: 3 });
  expect(new Set(Object.values(states()))).toEqual(new Set(['revoked']));
  next.close();
});

it('has nothing to do in a backup from before remote access', () => {
  const old = new Database(':memory:');
  expect(restoreSeal.sealRestore(t.db.conn, old, deps)).toEqual({ revoked: 0 });
  expect(restoreSeal.countRestore(null, old)).toBe(0);
  old.close();
});
