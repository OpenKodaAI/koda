import { expect, it } from 'vitest';
import { newKeyPair } from '@koda/noise';
import { toKodaError } from '@koda/contracts/errors';
import { CONTRACT_VERSION } from '@koda/contracts/version';
import { DEVICE_SCOPES, type DeviceScope } from '@koda/contracts/procedure-meta';
import { meta, procedureMeta, type KodaClient } from '@koda/contracts/rpc';
import { defaultRoutes, startFakeProviderServer } from '../../../../test/fake-provider-http';
import { random, turnedAway } from '../../../../test/fixtures/m10-remote-phone';
import { desktopFixture, turn } from './m4-fixture';
import { POLL, forbidden, lastWord, remoteOf } from './m10-remote-fixture';

/** A phone against the composed Core, over its real sockets. */

const desktop = desktopFixture(() => startFakeProviderServer([...defaultRoutes]));
async function open() {
  const t = await desktop();
  return { t, remote: await remoteOf(t) };
}
type Call = (input: unknown) => Promise<unknown>;
const at = (client: KodaClient, path: string) =>
  path
    .split('.')
    .reduce<unknown>((part, name) => Reflect.get(part as object, name), client) as Call;
const refusal = (work: Promise<unknown>) =>
  work.then(
    () => 'served',
    (error: unknown) => toKodaError(error),
  );

it('L24 AC 5: a device with every scope reaches no local-only procedure of the contract', async () => {
  const { t, remote } = await open();
  const { client } = await remote.device([...DEVICE_SCOPES]);
  const local = Object.entries(meta).filter(([, { access }]) => access === 'local-only');
  expect(local.length).toBeGreaterThan(200);
  for (const [path] of local) {
    // The phone may say 50 things in a second of the Core's clock.
    t.clock.advance(20);
    expect(await refusal(at(client, path)({})), path).toMatchObject(forbidden('local_only'));
  }
}, 60_000);

it('L24 AC 5: every other procedure names a scope, and a device without it is refused', async () => {
  const { t, remote } = await open();
  const { client } = await remote.device();
  // The contract gives every device `read`. This row is one that somebody changed.
  t.db.prepare(`update remote_devices set scopes = '["observe"]'`).run();
  const rest = Object.entries(meta).filter(([, { access }]) => access !== 'local-only');
  for (const [path, { access }] of rest) {
    const scope = procedureMeta(path)?.scope;
    expect(['remote-allowed', 'remote-with-approval'], path).toContain(access);
    if (scope === 'observe') continue;
    t.clock.advance(20);
    expect(await refusal(at(client, path)({})), path).toMatchObject(forbidden('scope'));
  }
  expect(procedureMeta('blobs.read')?.scope).toBe('read');
  expect(await refusal(at(client, 'blobs.read')({}))).toMatchObject(forbidden('scope'));
}, 60_000);

it('L24 AC 5: a phone that is not a device yet can only pair', async () => {
  const { remote } = await open();
  await remote.pair();
  await remote.code();
  const { client } = await remote.open(newKeyPair(random));
  const closed = Object.keys(meta).filter(
    (path) => !procedureMeta(path)?.principals?.includes('pairing'),
  );
  expect(closed).toHaveLength(Object.keys(meta).length - 3);
  // It has five seconds to claim, and 200 calls at once.
  for (const path of closed.filter((_, index) => index % 4 === 0)) {
    expect(await refusal(at(client, path)({})), path).toMatchObject(forbidden('principal'));
  }
});

it('L24 AC 11: nothing is chosen for a device, so it reads and writes until it is removed', async () => {
  const { t, remote } = await open();
  const { device } = await remote.device();
  expect(device.scopes).toEqual(['read', 'chat']);
  expect(device.expiresAt).toBeNull();
  const renewed = await t.client.remote.devices.renew({ id: device.id, days: 7 });
  expect(Date.parse(renewed.value.expiresAt ?? '') - t.clock.now()).toBe(7 * 86_400_000);
  await t.client.remote.configure({ deviceLifetimeDays: 90 });
  const usual = await t.client.remote.devices.renew({ id: device.id });
  expect(Date.parse(usual.value.expiresAt ?? '') - t.clock.now()).toBe(90 * 86_400_000);
  const forGood = await t.client.remote.devices.renew({ id: device.id, days: null });
  expect(forGood.value.expiresAt).toBeNull();
});

it('L24 AC 12: the socket of the phone ends before the approval and before it comes back', async () => {
  const { t, remote } = await open();
  await remote.pair();
  const key = newKeyPair(random);
  const { pairingId, token } = await remote.code();
  const first = await remote.open(key);
  const { sas } = (
    await first.client.remote.pairing.claim({ token, name: 'Tablet', platform: 'android' })
  ).value;
  first.phone.ws.terminate();
  await first.phone.ended;

  const second = await remote.open(key);
  const states: string[] = [];
  const watching = (async () => {
    for await (const item of await second.client.remote.pairing.result({ pairingId })) {
      if (item.type !== 'items') continue;
      for (const one of item.items) {
        states.push(one.state);
        expect(one.sas).toBe(sas);
      }
    }
  })().catch(() => undefined);
  await expect.poll(() => states, POLL).toEqual(['claimed']);
  await remote.approve(pairingId);
  await expect.poll(() => states, POLL).toEqual(['claimed', 'approved']);
  await watching;
  second.phone.ws.terminate();

  const { client } = await remote.open(key);
  const { principal } = await client.system.hello({
    contractVersion: CONTRACT_VERSION,
    client: { kind: 'dev', version: '1' },
  });
  const devices = await t.client.remote.devices.list({});
  expect(principal).toBe(`device:${devices.find(({ name }) => name === 'Tablet')?.id ?? ''}`);
});

it('L24 AC 16: no device reads or gives a secret, and one that may chat can stop the question', async () => {
  const { t, remote } = await open();
  for (const scope of DEVICE_SCOPES) {
    const { client, phone } = await remote.device([...new Set<DeviceScope>(['read', scope])]);
    for (const path of ['secrets.reveal', 'secrets.submitRequested'])
      expect(await refusal(at(client, path)({})), `${scope} ${path}`).toMatchObject(
        forbidden('local_only'),
      );
    phone.ws.terminate();
    await phone.ended;
    t.clock.advance(1_000);
  }

  const { client } = await remote.device();
  const { conversationId } = await t.chat();
  const args = { name: 'Service', host: 'example.test', purpose: 'Connect' };
  await t.load([
    turn([{ toolCall: { name: 'request_secret', args } }]),
    { when: { toolResultFor: 'request_secret' }, ...turn([{ text: 'Closed.' }]) },
  ]);
  const { runId } = (
    await client.sessions.send({
      conversationId,
      text: 'Ask in a form',
      uploadIds: [],
      delivery: 'queue',
    })
  ).value;
  const form = () =>
    t.db.prepare('select id, state from secure_forms where run_id = ?').get(runId) as
      { id: `scf_${string}`; state: string } | undefined;
  await expect
    .poll(() => {
      t.clock.advance(0);
      return form();
    }, POLL)
    .toMatchObject({ state: 'pending' });
  const requestId = form()?.id ?? 'scf_';
  expect(await refusal(client.secrets.submitRequested({ requestId, value: 'x' }))).toMatchObject(
    forbidden('local_only'),
  );
  expect((await client.secrets.cancelRequested({ requestId })).value).toEqual({ ok: true });
  expect(form()?.state).toBe('cancelled');
  await t.waitForRun(runId);
});

it('L24 AC 10: a device that is removed loses its stream and its key at once', async () => {
  const { t, remote } = await open();
  const { client, phone, id, key } = await remote.device();
  const stream = await client.status.watch({ clientId: 'phone', visible: true, focused: true });
  const first = await stream.next();
  expect(first.done).toBe(false);
  const rest = stream.next().then(
    () => 'more',
    () => 'ended',
  );
  const from = performance.now();
  await t.client.remote.devices.revoke({ id });
  expect(await phone.ended).toEqual({ code: 4401, reason: '' });
  expect(lastWord(phone)).toBe('{"refused":"revoked"}');
  expect(performance.now() - from).toBeLessThan(1_000);
  await rest;
  expect(await turnedAway(remote.options(key))).toMatchObject({ word: { refused: 'revoked' } });
});
