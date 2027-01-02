import { afterEach, beforeEach, expect, it, onTestFinished, vi } from 'vitest';
import type { PairingProgress } from '@koda/contracts/views/remote';
import { createMockCore } from '..';

/** `remote.*` of the mock: the states of L24 §4.1 and §4.2 with the refusals of the Core. */

beforeEach(() => {
  vi.useFakeTimers({ now: new Date('2026-11-18T15:20:00') });
});
afterEach(() => {
  vi.useRealTimers();
});

function open(query = '') {
  const core = createMockCore({ params: new URLSearchParams(`live=off&${query}`) });
  onTestFinished(() => core.dispose());
  const { client } = core;
  const settle = async <T>(work: Promise<T>) => {
    const done = work.then(
      (value) => ({ value }),
      (error: { code?: string }) => ({ code: error.code }),
    );
    await vi.advanceTimersByTimeAsync(1_000);
    return done;
  };
  const configure = (change: object) =>
    settle(client.remote.configure({ ...change, idempotencyKey: crypto.randomUUID() }));
  const enable = () => settle(client.remote.enable({ idempotencyKey: crypto.randomUUID() }));
  return { core, client, settle, configure, enable };
}

it('is off at first, listens after it is allowed and has no address while it is off', async () => {
  const t = open();
  expect(await t.client.remote.status({})).toMatchObject({
    enabled: false,
    state: 'off',
    reach: 'local',
    urls: [],
  });
  await t.enable();
  expect(await t.client.remote.status({})).toMatchObject({
    enabled: true,
    state: 'listening',
    urls: ['http://localhost:7319'],
  });
  await t.settle(t.client.remote.disable({ idempotencyKey: crypto.randomUUID() }));
  expect(await t.client.remote.status({})).toMatchObject({
    enabled: false,
    state: 'off',
    urls: [],
  });
});

it.each([
  [{ reach: 'tunnel' }, 'remote.invalid_origin'],
  [{ reach: 'relay' }, 'remote.invalid_origin'],
  [{ tunnelClientHeader: 'cookie' }, 'remote.invalid_origin'],
])('refuses %j and keeps what it had', async (change, code) => {
  const t = open();
  expect(await t.configure(change)).toEqual({ code });
  expect((await t.client.remote.status({})).reach).toBe('local');
});

it('stays off when the port is taken, and keeps the way that works when a new one fails', async () => {
  const taken = open();
  await taken.configure({ port: 8_080 });
  expect(await taken.enable()).toEqual({ code: 'remote.port_in_use' });
  expect(await taken.client.remote.status({})).toMatchObject({ enabled: false, state: 'off' });
  const t = open();
  await t.configure({ reach: 'tailscale' });
  await t.enable();
  expect(await t.configure({ reach: 'relay', relayUrl: 'https://closed.example.com' })).toEqual({
    code: 'remote.room_not_allowed',
  });
  expect(await t.client.remote.status({})).toMatchObject({
    reach: 'tailscale',
    state: 'listening',
  });
});

it('stays on and waits when something is missing in Tailscale', async () => {
  const t = open();
  await t.configure({ reach: 'tailscale', port: 8_082 });
  await t.enable();
  expect(await t.client.remote.status({})).toMatchObject({
    enabled: true,
    state: 'error',
    urls: [],
    error: { key: 'remote.tailscale_unavailable', params: { reason: 'https_disabled' } },
  });
  await t.configure({ port: 7_319 });
  const status = await t.client.remote.status({});
  expect(status).toMatchObject({ state: 'listening' });
  expect(status.error).toBeUndefined();
});

it('names its room as soon as a relay is set, before it is on', async () => {
  const t = open();
  await t.configure({ reach: 'relay', relayUrl: 'https://relay.example.com' });
  const { relay } = await t.client.remote.status({});
  expect(relay).toMatchObject({ state: 'off' });
  expect(relay?.roomId).toMatch(/^[A-Za-z0-9_-]{43}$/);
});

async function pair(t: ReturnType<typeof open>) {
  const seen: PairingProgress[] = [];
  const { value } = await t.client.remote.pairing.start({
    scopes: ['read', 'chat'],
    idempotencyKey: crypto.randomUUID(),
  });
  const { pairingId } = value;
  void (async () => {
    for await (const frame of await t.client.remote.pairing.result({ pairingId }))
      if (frame.type === 'items') seen.push(...frame.items);
  })();
  await vi.advanceTimersByTimeAsync(0);
  return { ...value, seen };
}

it('goes from an open code to a claim and to a paired device', async () => {
  const t = open('seed=empty');
  await expect(pair(t)).rejects.toMatchObject({ code: 'remote.disabled' });
  await t.configure({ reach: 'tailscale' });
  await t.enable();
  const { pairingId, seen, qr } = await pair(t);
  expect(qr).toMatch(/^https:\/\/this-mac\..*\/pair#/);
  const approve = () =>
    t.settle(
      t.client.remote.pairing.approve({
        pairingId,
        sasConfirmed: true,
        scopes: ['read'],
        expiresInDays: 7,
        idempotencyKey: crypto.randomUUID(),
      }),
    );
  expect(await approve()).toEqual({ code: 'remote.pairing_invalid' });
  await vi.advanceTimersByTimeAsync(5_000);
  expect(seen.at(-1)).toMatchObject({ state: 'claimed', sas: expect.stringMatching(/^\d{6}$/) });
  await approve();
  expect(seen.map(({ state }) => state)).toEqual(['open', 'claimed', 'approved']);
  expect(await t.client.remote.devices.list({})).toMatchObject([
    { state: 'active', scopes: ['read'], expiresAt: '2026-11-25T15:20:00.000Z' },
  ]);
});

it('ends an open code when another one starts, when it is denied and when its time is up', async () => {
  const t = open();
  await t.enable();
  const first = await pair(t);
  const second = await pair(t);
  await vi.advanceTimersByTimeAsync(0);
  expect(first.seen.at(-1)?.state).toBe('expired');
  await vi.advanceTimersByTimeAsync(5_000);
  await t.settle(
    t.client.remote.pairing.reject({
      pairingId: second.pairingId,
      idempotencyKey: crypto.randomUUID(),
    }),
  );
  expect(second.seen.at(-1)?.state).toBe('rejected');
  const third = await pair(t);
  await vi.advanceTimersByTimeAsync(5 * 60_000);
  expect(third.seen.at(-1)?.state).toBe('expired');
});

it('keeps a revoked device in the list and refuses to renew it', async () => {
  const t = open();
  const [device] = await t.client.remote.devices.list({});
  const id = device?.id as `dev_${string}`;
  await t.client.remote.devices.revoke({ id, idempotencyKey: crypto.randomUUID() });
  expect((await t.client.remote.devices.list({})).find((row) => row.id === id)).toMatchObject({
    state: 'revoked',
    webauthnRegistered: false,
  });
  await expect(
    t.client.remote.devices.renew({ id, idempotencyKey: crypto.randomUUID() }),
  ).rejects.toMatchObject({ code: 'remote.device_revoked' });
});

it('takes the right to type back from the devices of a terminal', async () => {
  const t = open();
  const [terminal] = await t.client.code.listTerminals({});
  const id = terminal?.id as `trm_${string}`;
  const row = t.core.state.code.terminals.get(id).row;
  const until = '2026-11-18T16:20:00.000Z';
  row.remoteInput = [
    { deviceId: 'dev_01JM0CK0000000000000000001', deviceName: 'Tablet', until },
    { deviceId: 'dev_01JM0CK0000000000000000002', deviceName: 'Phone', until },
  ];
  const end = (deviceId?: string) =>
    t.client.remote.endInputGrant({
      terminalId: id,
      ...(deviceId ? { deviceId } : {}),
      idempotencyKey: crypto.randomUUID(),
    });
  expect((await end('dev_01JM0CK0000000000000000001')).value).toEqual({ ended: 1 });
  expect((await end()).value).toEqual({ ended: 1 });
  expect((await end()).value).toEqual({ ended: 0 });
});
