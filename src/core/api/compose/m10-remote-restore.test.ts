import { truncateSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { expect, it } from 'vitest';
import { RESTORE_REQUEST_FILE } from '@koda/contracts/restore-request';
import { defaultRoutes, startFakeProviderServer } from '../../../../test/fake-provider-http';
import { connect, turnedAway } from '../../../../test/fixtures/m10-remote-phone';
import { POLL, desktopFixture, type Desktop } from './m4-fixture';
import { lastWord, remoteOf } from './m10-remote-fixture';

/** What a restore does to the devices (L24 §5.8, L02 §5.10 step 7). */

const desktop = desktopFixture(() => startFakeProviderServer([...defaultRoutes]));

async function backup(t: Desktop) {
  const { value } = await t.client.storage.backup({});
  await t.waitForJob(value.jobId);
  const found = (await t.client.storage.listBackups({})).items.find((b) => b.kind === 'manual');
  return found?.id ?? '';
}
const subscribe = (t: Desktop, id: string) =>
  t.db
    .prepare(
      `insert into remote_push_subscriptions (device_id, endpoint, p256dh, auth, created_at)
       values (?, ?, zeroblob(65), zeroblob(16), 0)`,
    )
    .run(id, `https://push.test/${id}`);
const states = async (t: Desktop) =>
  Object.fromEntries((await t.client.remote.devices.list({})).map(({ id, state }) => [id, state]));
const listening = (t: Desktop) =>
  expect.poll(async () => (await t.client.remote.status({})).state, POLL).toBe('listening');
const count = (t: Desktop, table: string) =>
  t.db.prepare(`select count(*) from ${table}`).pluck().get();
const asked = (t: Desktop) =>
  t.hostBridge.calls.flatMap(({ method, params }) => (method === 'os.confirm' ? [params] : []));

it('L24 AC 40 / L02 AC 38: a device that was removed after the backup stays out after a restore', async () => {
  const t = await desktop();
  const remote = await remoteOf(t);
  const kept = await remote.pair();
  const lost = await remote.pair();
  subscribe(t, kept.id);
  subscribe(t, lost.id);
  await remote.code();
  const backupId = await backup(t);
  await t.client.remote.devices.revoke({ id: lost.id });
  const late = await remote.pair();

  t.dialogs.confirmed = true;
  await t.client.storage.restore({ backupId, confirm: 'restore' });
  expect(asked(t)).toContainEqual(
    expect.objectContaining({
      detailKey: 'storage.confirm.restore_kept.detail',
      params: { devices: 1, rules: '-', folders: '-', other: '-' },
    }),
  );
  await t.restart('restore');

  expect(await states(t)).toEqual({ [kept.id]: 'active', [lost.id]: 'revoked' });
  expect(count(t, 'remote_pairings')).toBe(0);
  expect(t.db.prepare('select device_id from remote_push_subscriptions').pluck().all()).toEqual([
    kept.id,
  ]);
  await listening(t);
  expect(await turnedAway(remote.options(lost.key))).toMatchObject({
    word: { refused: 'revoked' },
  });
  expect(await connect(remote.options(late.key))).toMatchObject({ code: 4401 });
  const { client } = await remote.open(kept.key);
  expect(await client.system.health({})).toMatchObject({ state: 'ready' });
});

it('L24 §5.13: a scope that was taken after the backup stays taken after a restore', async () => {
  const t = await desktop();
  const remote = await remoteOf(t);
  const { id, key } = await remote.pair(['read', 'chat', 'manage']);
  const backupId = await backup(t);
  await t.client.remote.devices.update({ id, scopes: ['read'] });
  t.dialogs.confirmed = true;
  await t.client.storage.restore({ backupId, confirm: 'restore' });
  await t.restart('restore');
  await listening(t);
  expect(await t.client.remote.devices.list({})).toMatchObject([{ id, scopes: ['read'] }]);
  const { client } = await remote.open(key);
  await expect(client.agents.create({} as never)).rejects.toMatchObject({ code: 'rpc.forbidden' });
});

it('L24 AC 40: when nobody can read the present data, no device of the backup comes back', async () => {
  const t = await desktop();
  const remote = await remoteOf(t);
  const [first, second] = [await remote.pair(), await remote.pair()];
  await backup(t);
  await t.restart('restore', {
    closed(dataDir) {
      truncateSync(join(dataDir, 'koda.db'), 5_000);
      const requestedAt = '2026-12-11T10:00:00.000Z';
      const request = JSON.stringify({ op: 'restore-latest', requestedAt });
      writeFileSync(join(dataDir, RESTORE_REQUEST_FILE), request);
    },
  });
  expect(await states(t)).toEqual({ [first.id]: 'revoked', [second.id]: 'revoked' });
  await listening(t);
  expect(await turnedAway(remote.options(first.key))).toMatchObject({
    word: { refused: 'revoked' },
  });
});

it('R4625: the server waits for the vault at a start, and keeps the key that the phones know', async () => {
  const t = await desktop();
  const remote = await remoteOf(t);
  const { key } = await remote.pair();
  await t.restart(false, { locked: true });
  await expect.poll(async () => (await t.client.remote.status({})).state, POLL).toBe('error');
  expect(await t.client.remote.status({})).toMatchObject({
    enabled: true,
    error: { key: 'vault.locked' },
  });
  await t.unlock();
  await listening(t);
  const { client } = await remote.open(key);
  expect(await client.system.health({})).toMatchObject({ state: 'ready' });
});

it('L24 §3.1: "Delete all data" ends every connection and removes every device first', async () => {
  const t = await desktop();
  const remote = await remoteOf(t);
  const { client, phone, key } = await remote.device();
  await client.system.health({});
  t.dialogs.confirmed = true;
  const { value } = await t.client.storage.wipe({ confirm: 'delete-all' });
  expect(value.results).toContainEqual({ step: 'devices', target: 'remote-devices', ok: true });
  expect(await phone.ended).toEqual({ code: 4401, reason: '' });
  expect(lastWord(phone)).toBe('{"refused":"revoked"}');
  expect(await turnedAway(remote.options(key))).toMatchObject({ word: { refused: 'revoked' } });
  // The database itself goes at the restart that follows.
  expect(Object.values(await states(t))).toEqual(['revoked']);
});
