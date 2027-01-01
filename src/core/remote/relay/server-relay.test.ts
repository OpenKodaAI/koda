import { once } from 'node:events';
import { connect as connectTls } from 'node:tls';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import WebSocket from 'ws';
import { keyPairFrom, type KeyPair } from '@koda/noise';
import { FakeClock, isKodaError } from '../../kernel';
import { settleOnClock } from '../../kernel/testing';
import { migratedTestDb, type MigratedTestDb } from '../../db/testing';
import { testKey, tokenOf } from '../testing';
import { connect, connected, openSocket, serverRig, turnedAway, until } from '../testing-server';
import { createLimits } from '../limits';
import { RELAY_SOURCE } from '../source';
import { createRelayClient, relayWait } from './client';
import { roomIdOf, roomKeyAt } from './room';
import { TEST_TLS } from '../../../../test/fake-provider-http/tunnel';
import { ONE_LOOPBACK, freePort } from '../../../../test/fixtures/m10-remote-phone';
import {
  relayUrl,
  testRelay,
  toThisComputer,
  type TestRelay,
} from '../../../../test/fixtures/m10-remote-relay';

/** Remote access over the real relay, with the phone on the other side (L24 §5.8). */

let t: MigratedTestDb;
let clock: FakeClock;
let relays: TestRelay[] = [];
let rigs: Awaited<ReturnType<typeof serverRig>>[] = [];
beforeEach(() => {
  t = migratedTestDb();
  if (!(t.clock instanceof FakeClock)) throw new Error('fake clock');
  clock = t.clock;
});
afterEach(async () => {
  for (const { remote } of rigs)
    await settleOnClock(clock, remote.shutdown(), { horizonMs: 1_000 });
  for (const relay of relays) await relay.close();
  rigs = [];
  relays = [];
  t.close();
});
let seed = 1;
const newKey = () => testKey((seed += 1));
const KEY = 'k'.repeat(43);
/** What the owner of a relay at this address puts on its command line. */
const roomAt = (url: string) => roomIdOf(roomKeyAt(url, KEY));
const scopes = ['read', 'chat'] as const;

async function relayOf(rooms?: string[], port?: number) {
  const at = port ?? (await freePort());
  const relay = await testRelay(rooms ?? [roomAt(relayUrl(at))], at);
  relays.push(relay);
  return relay;
}
async function core(url: string) {
  const rig = await serverRig(t, {
    values: { reach: 'relay', relayUrl: url },
    relay: createRelayClient({
      clock,
      logger: t.logger,
      jitter: () => 0.5,
      connect: toThisComputer,
    }),
  });
  rigs.push(rig);
  rig.secrets.stored.set('relay_room_key', KEY);
  const state = () => rig.remote.status();
  const phone = (key: KeyPair) => ({
    port: Number(new URL(url).port),
    ca: relays[0]?.ca ?? '',
    origin: state().urls[0] ?? '',
    key,
    coreKey: keyPairFrom(Buffer.from(rig.secrets.stored.get('core_static_key') ?? '', 'base64url'))
      .publicKey,
  });
  /** A device without the way through the sockets. */
  function pair(key: KeyPair) {
    const { url: code } = rig.remote.startPairing({ scopes: [...scopes] }, 'local-desktop');
    const peer = { key: key.publicKey, handshakeHash: new Uint8Array(32), source: null };
    const { pairingId } = rig.remote.pairing.claim(
      { token: tokenOf(code), name: 'Phone', platform: 'ios' },
      peer,
    );
    return rig.remote.pairing.approve({ pairingId, scopes, expiresInDays: 30 }, 'local-desktop');
  }
  return { ...rig, state, phone, pair };
}
const codeOf = (work: Promise<unknown>) =>
  work.then(
    () => 'done',
    (error: unknown) => (isKodaError(error) ? error.code : String(error)),
  );

describe('the Core at its relay', () => {
  it('attaches, tells its room and carries a device', async () => {
    const relay = await relayOf();
    const { remote, state, phone, pair, clients } = await core(relay.url);
    await remote.enable('local-desktop');
    expect(state()).toMatchObject({
      state: 'listening',
      urls: [`${relay.url}/r/${roomAt(relay.url)}/`],
      relay: { url: relay.url, roomId: roomAt(relay.url), state: 'attached' },
    });
    const key = newKey();
    const device = pair(key);
    expect(device.origin).toBe(`${relay.url}/r/${roomAt(relay.url)}/`);
    const one = await connected(phone(key));
    one.say('hello');
    expect(await one.hear()).toBe('hello');
    expect(clients.map(({ principal }) => principal)).toEqual([`device:${device.id}`]);
    expect(remote.devices.get(device.id)).toMatchObject({ lastSource: 'relay' });
    // Longer than a stranger may stay, for the Core and for the relay.
    clock.advance(6_000);
    one.say('still here');
    expect(await one.hear()).toBe('still here');
    remote.devices.revoke(device.id, 'local-desktop');
    expect(await one.ended).toMatchObject({ code: 4401 });
    // The word is for the owner of the key and not for the relay.
    expect(await turnedAway(phone(key))).toEqual({
      word: { refused: 'revoked' },
      ended: { code: 4401, reason: '' },
    });
    expect(await connect(phone(newKey()))).toEqual({ code: 4401, reason: '' });
  });

  it.skipIf(ONE_LOOPBACK)(
    'R4894: a flood over the relay costs a paired phone nothing, there or on a direct way',
    async () => {
      const relay = await relayOf();
      const { remote, phone, pair } = await core(relay.url);
      await remote.enable('local-desktop');
      const key = newKey();
      pair(key);
      const flood = (count: number) =>
        Promise.all(
          Array.from({ length: count }, () => connect({ ...phone(newKey()), from: '127.0.0.2' })),
        );
      const limits = createLimits(t);
      while (!limits.blocked(RELAY_SOURCE)) await flood(4);
      // The relay hands on 20 in a second, and the Core reads five times as many of everybody.
      const codes = (await flood(80)).map((one) => ('code' in one ? one.code : 0));
      expect(codes).toContain(4429);
      const one = await connected(phone(key));
      one.say('here');
      expect(await one.hear()).toBe('here');
      // The other ways have counters, blocks and rooms of their own.
      while (limits.mayGreet(RELAY_SOURCE));
      for (const source of [null, '192.168.0.7']) {
        expect(limits.blocked(source)).toBe(false);
        expect(limits.mayGreet(source)).toBe(true);
      }
    },
  );

  it('L24 AC 28: says that its room is not allowed, and does not stay on', async () => {
    const relay = await relayOf([roomIdOf('b'.repeat(43))]);
    const { remote, state, values } = await core(relay.url);
    expect(await codeOf(remote.enable('local-desktop'))).toBe('remote.room_not_allowed');
    expect(values.enabled).toBe(false);
    expect(state()).toMatchObject({ state: 'off', relay: { state: 'off' } });
    // Left on by an earlier start, it goes on trying and says why.
    values.enabled = true;
    await remote.start();
    await until(() => state().state === 'error');
    expect(state()).toMatchObject({
      error: { key: 'remote.room_not_allowed' },
      relay: { roomId: roomAt(relay.url), state: 'error' },
    });
  });

  it('tells the room before the relay is there, and not while the vault is closed', async () => {
    const url = 'https://relay.example';
    const { remote, state, secrets } = await core(url);
    secrets.lock(true);
    await remote.start();
    expect(state().relay).toEqual({ url, state: 'off' });
    secrets.lock(false);
    await remote.retry();
    expect(state().relay).toEqual({ url, roomId: roomAt(url), state: 'off' });
  });

  it('comes back when the relay does, with the same room and without a new pairing', async () => {
    const relay = await relayOf();
    const { remote, state, phone, pair } = await core(relay.url);
    await remote.enable('local-desktop');
    const key = newKey();
    pair(key);
    remote.startPairing({ scopes: [...scopes] }, 'local-desktop');
    const one = await connected(phone(key));
    await relay.close();
    expect(await one.ended).toMatchObject({ code: 1012 });
    await until(() => state().state === 'error');
    expect(state().error?.key).toBe('remote.relay_unreachable');
    expect(remote.connections.count()).toBe(0);
    relays = [];
    const again = await relayOf(undefined, relay.port);
    clock.advance(999);
    expect(state().state).toBe('error');
    clock.advance(1);
    expect(state()).toMatchObject({ state: 'starting', relay: { state: 'connecting' } });
    await until(() => state().state === 'listening');
    expect(again.port).toBe(relay.port);
    expect((await connected(phone(key))).hello).toBeDefined();
    expect(remote.pairing.open()).toBe(true);
  });

  it('starts without the relay, and tries at once when the network is back', async () => {
    const relay = await relayOf();
    await relay.close();
    relays = [];
    const { remote, state, values } = await core(relay.url);
    values.enabled = true;
    await remote.start();
    for (let failures = 1; failures <= 4; failures += 1) {
      await until(() => state().state === 'error');
      if (failures < 4) clock.advance(2 ** (failures - 1) * 1_000);
    }
    await relayOf(undefined, relay.port);
    await remote.networkChanged();
    await until(() => state().state === 'listening');
    // The old network took the connection with it, and nobody said so.
    await remote.networkChanged();
    clock.advance(5_000);
    await until(() => state().state !== 'listening');
    clock.advance(1_000);
    await until(() => state().state === 'listening');
  });

  it('R5310: a relay that was left cannot stand at the next one, and its phones stay out', async () => {
    const [old, next] = [await relayOf(), await relayOf()];
    const { remote, state, phone, pair, secrets } = await core(old.url);
    await remote.enable('local-desktop');
    const key = newKey();
    pair(key);
    expect((await connected(phone(key))).hello).toBeDefined();
    await remote.configure({ relayUrl: next.url }, 'local-desktop');
    expect(state().relay).toEqual({
      ...{ url: next.url, roomId: roomAt(next.url), state: 'attached' },
    });
    // What the first relay read when the Core attached, said at the second.
    const intruder = new WebSocket(`${next.url.replace('https', 'wss')}/v1/core`, {
      createConnection: () =>
        connectTls({ port: next.port, host: '127.0.0.1', servername: TEST_TLS.host, ca: next.ca }),
    });
    await once(intruder, 'open');
    intruder.send(JSON.stringify({ type: 'attach', v: 1, roomKey: roomKeyAt(old.url, KEY) }));
    expect((await once(intruder, 'close'))[0]).toBe(4403);
    expect(state().relay?.state).toBe('attached');
    expect(secrets.stored.get('relay_room_key')).toBe(KEY);
    // The first relay served the app of this phone, so it could have read its key.
    const moved = { ...phone(key), port: next.port, ca: next.ca };
    expect(await connect(moved)).toEqual({ code: 4401, reason: '' });
    // Back at the first one everything is as before.
    await remote.configure({ relayUrl: old.url }, 'local-desktop');
    expect((await connected(phone(key))).hello).toBeDefined();
  });

  it('a certificate that nobody signed is no relay', async () => {
    const relay = await relayOf();
    const rig = await core(relay.url.replace('api.vendor.test', 'other.test'));
    expect(await codeOf(rig.remote.enable('local-desktop'))).toBe('remote.relay_unreachable');
    expect(relay.said()).not.toContain('core.attached');
  });

  it('30 strangers in ten minutes close the door for unknown keys and not for a device', async () => {
    const relay = await relayOf();
    const { remote, phone, pair, state } = await core(relay.url);
    await remote.enable('local-desktop');
    const key = newKey();
    pair(key);
    const lines = () =>
      Number(
        t.db.conn
          .prepare("select count(*) from events where name = 'remote.handshake_failed'")
          .pluck()
          .get(),
      );
    /** The Core's answer. The relay takes 20 of one address in a second. */
    const come = async (own = newKey()) => {
      for (;;) {
        const one = await connect(phone(own));
        if (!('code' in one)) return 'in';
        if (one.code !== 4429) return one.code;
      }
    };
    for (let at = 0; at < 30; at += 1) expect(await come()).toBe(4401);
    expect(lines()).toBe(30);
    expect(await come()).toBe(4401);
    expect(lines()).toBe(30);
    expect(await come(key)).toBe('in');
    // A new pairing on this computer opens it again.
    remote.startPairing({ scopes: [...scopes] }, 'local-desktop');
    expect(await come()).toBe('in');
    expect(state().state).toBe('listening');
  });

  it.skipIf(ONE_LOOPBACK)(
    'L24 AC 35: a device gets in while strangers hold every place',
    async () => {
      const relay = await relayOf();
      const { remote, phone, pair } = await core(relay.url);
      await remote.enable('local-desktop');
      const key = newKey();
      pair(key);
      const stranger = () => openSocket({ ...phone(newKey()), from: '127.0.0.2' });
      const strangers = [1, 2, 3, 4, 5].map(stranger);
      await Promise.all(strangers.map(({ opened }) => opened));
      expect(await strangers[0]?.ended).toMatchObject({ code: 4429 });
      const one = await connected(phone(key));
      for (let at = 0; at < 20; at += 1) await stranger().opened;
      one.say('through');
      expect(await one.hear()).toBe('through');
      for (let at = 0; at < 20; at += 1) await stranger().opened;
      one.say('and again');
      expect(await one.hear()).toBe('and again');
    },
  );
});

it('waits 1 s, then twice as long each time up to a minute, 20 % around it', () => {
  expect([1, 2, 3, 6, 7, 50].map((failures) => relayWait(failures, 0.5))).toEqual([
    1_000, 2_000, 4_000, 32_000, 60_000, 60_000,
  ]);
  expect(relayWait(1, 0)).toBe(800);
  expect(relayWait(7, 1)).toBeCloseTo(72_000);
});
