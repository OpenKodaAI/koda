import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { Initiator, keyPairFrom, type KeyPair } from '@koda/noise';
import { FakeClock } from '../kernel';
import { settleOnClock } from '../kernel/testing';
import { migratedTestDb, type MigratedTestDb } from '../db/testing';
import { prologueOf } from './greeting';
import { testKey, tokenOf } from './testing';
import {
  connect,
  connected,
  openSocket,
  random,
  turnedAway,
  serverRig,
  silent,
  turns,
  until,
  type Phone,
  type PhoneOptions,
} from './testing-server';

/** What a stranger can do to the phones of the user, over real sockets (L24 §5.5, §5.7, §7). */

type Rig = Awaited<ReturnType<typeof serverRig>>;
let t: MigratedTestDb;
let rigs: Rig[] = [];
beforeEach(() => {
  t = migratedTestDb();
});
afterEach(async () => {
  for (const { remote } of rigs) {
    const work = remote.shutdown();
    if (t.clock instanceof FakeClock) await settleOnClock(t.clock, work, { horizonMs: 1_000 });
  }
  rigs = [];
  t.close();
});
const scopes = ['read', 'chat'] as const;
const BARE = { code: 4401, reason: '' };
const behindTunnel = {
  values: {
    reach: 'tunnel',
    publicOrigin: 'https://koda.example.org',
    tunnelClientHeader: 'X-Client-IP',
  },
} as const;
const from = (address: string) => ({ headers: { 'X-Client-IP': address } });

async function start(options: Parameters<typeof serverRig>[1] = {}) {
  const rig = await serverRig(t, options);
  rigs.push(rig);
  await rig.remote.enable('local-desktop');
  const origin = rig.remote.status().urls[0] ?? '';
  const phone = (key: KeyPair, more: Partial<PhoneOptions> = {}): PhoneOptions => {
    const secret = Buffer.from(rig.secrets.stored.get('core_static_key') ?? '', 'base64url');
    return { port: rig.port, origin, key, coreKey: keyPairFrom(secret).publicKey, ...more };
  };
  const code = () => rig.remote.startPairing({ scopes: [...scopes] }, 'local-desktop');
  const pair = (key: KeyPair, days = 30) => {
    const { pairing } = rig.remote;
    const peer = { key: key.publicKey, handshakeHash: random(32), source: null };
    const input = { token: tokenOf(code().url), name: 'Phone', platform: 'ios' } as const;
    const { pairingId } = pairing.claim(input, peer);
    return pairing.approve({ pairingId, scopes, expiresInDays: days }, 'local-desktop');
  };
  /** A first message, as somebody on the way could have kept it. */
  const recorded = (key: KeyPair) =>
    new Initiator(
      { prologue: prologueOf(origin), staticKey: key, random },
      phone(key).coreKey,
    ).write();
  return { ...rig, origin, phone, code, pair, recorded };
}
const count = (name: string) =>
  Number(t.db.conn.prepare('select count(*) from events where name = ?').pluck().get(name));
async function works(phone: Phone): Promise<void> {
  phone.say('x');
  expect(await phone.hear()).toBe('x');
}
/** The rest of a phone that has its socket already. */
async function greets(socket: ReturnType<typeof openSocket>, options: PhoneOptions) {
  const initiator = new Initiator(
    { prologue: prologueOf(options.origin), staticKey: options.key, random },
    options.coreKey,
  );
  socket.ws.send(initiator.write());
  const answer = await socket.message();
  if (!answer) return socket.ended;
  const { transport } = initiator.read(answer);
  for (const one of transport.send(Buffer.from('x'))) socket.ws.send(one);
  const echo = transport.receive((await socket.message()) ?? new Uint8Array());
  return echo && Buffer.from(echo).toString();
}

describe('R4785: who waits before the handshake', () => {
  it('no number of silent sockets cuts a phone that has its WebSocket', async () => {
    const { port, origin, phone, pair } = await start();
    const key = testKey(5);
    pair(key);
    const socket = openSocket({ port, origin });
    expect(await socket.opened).toBe(true);
    const flood = await Promise.all(Array.from({ length: 200 }, () => silent(port)));
    let left = flood.length;
    for (const { closed } of flood) void closed.then(() => (left -= 1));
    await until(() => left <= 64);
    expect(await greets(socket, phone(key))).toBe('x');
    for (const one of flood) one.socket.destroy();
  }, 60_000);

  it('newer WebSockets cut no phone in its first second, and keep the next one out no longer', async () => {
    const { port, origin, phone, pair } = await start();
    const key = testKey(5);
    pair(key);
    const socket = openSocket({ port, origin });
    await socket.opened;
    const flood = Array.from({ length: 300 }, () => openSocket({ port, origin }));
    await Promise.all(flood.map(({ opened }) => opened));
    expect(await greets(socket, phone(key))).toBe('x');
    // The room has a limit, and the ones that came too late got nothing.
    const open = () => flood.filter(({ ws }) => ws.readyState === ws.OPEN).length;
    expect(open()).toBeLessThanOrEqual(256);
    t.clock.advance(1_000);
    await works(await connected(phone(key)));
    for (const { ws } of flood) ws.terminate();
  }, 60_000);

  it('one address behind the tunnel cannot fill the room of the others', async () => {
    const { port, origin, phone, pair } = await start(behindTunnel);
    const key = testKey(5);
    pair(key);
    const flood = Array.from({ length: 300 }, () =>
      openSocket({ port, origin, ...from('203.0.113.9') }),
    );
    await Promise.all(flood.map(({ opened }) => opened));
    await turns(50);
    expect(flood.filter(({ ws }) => ws.readyState === ws.OPEN)).toHaveLength(64);
    await works(await connected(phone(key, from('203.0.113.10'))));
    for (const { ws } of flood) ws.terminate();
  }, 60_000);

  it('recorded first messages of one address leave the place of a phone alone', async () => {
    const { port, origin, phone, pair, recorded } = await start(behindTunnel);
    const [key, other] = [testKey(5), testKey(6)];
    pair(key);
    pair(other);
    const message = recorded(other);
    const socket = await connected(phone(key, from('203.0.113.10')));
    let answered = 0;
    for (let i = 0; i < 80; i += 1) {
      const replay = openSocket({ port, origin, ...from('203.0.113.9') });
      if (!(await replay.opened)) continue;
      replay.ws.send(message);
      if (await replay.message()) answered += 1;
    }
    expect(answered).toBe(64);
    await works(socket);
  }, 60_000);
});

describe('R4786, R4787: a block is for strangers', () => {
  const attacker = from('2001:db8:1:2:bad:bad:bad:bad');
  const home = from('2001:db8:1:2:1c3f:77ff:fe01:1');
  const blocks = () =>
    t.db.conn.prepare("select subject from remote_blocks where subject like 'src:%'").pluck().all();

  it('ten bad handshakes in the same network do not close the door for a paired phone', async () => {
    const { phone, pair, code } = await start(behindTunnel);
    const [key, old] = [testKey(5), testKey(6)];
    pair(key);
    pair(old, 1);
    t.clock.advance(86_400_000);
    for (let i = 0; i < 10; i += 1)
      expect(await connect(phone(testKey(20 + i), attacker))).toEqual(BARE);
    expect(blocks()).toEqual(['src:2001:db8:1:2::/64']);
    const told = count('remote.handshake_failed');
    await works(await connected(phone(key, home)));
    // Not even while a pairing is open: who is no device waits until the block is over.
    code();
    expect(await connect(phone(testKey(40), attacker))).toEqual(BARE);
    expect(await connect(phone(old, home))).toEqual(BARE);
    expect(count('remote.handshake_failed')).toBe(told);
    t.clock.advance(15 * 60_000);
    code();
    await works(await connected(phone(testKey(40), attacker)));
  });

  it('reads the first messages of a blocked address at a bounded rate', async () => {
    const { phone, pair } = await start(behindTunnel);
    const key = testKey(5);
    pair(key);
    for (let i = 0; i < 10; i += 1) await connect(phone(testKey(20 + i), attacker));
    const flood = async () => {
      for (let i = 0; i < 40; i += 1)
        expect(await connect(phone(testKey(1), attacker))).toEqual(BARE);
    };
    await flood();
    // The honest limit: whoever sends more than the bucket holds keeps the phone waiting.
    expect(await connect(phone(key, home))).toEqual(BARE);
    await works(await connected(phone(key, from('192.0.2.7'))));
    t.clock.advance(50);
    await works(await connected(phone(key, home)));
  }, 60_000);
});

describe('R4788: what a first message learns', () => {
  it('a recorded one gets the same from an active, an expired and a removed device', async () => {
    const { remote, port, origin, pair, recorded } = await start();
    const keys = { active: testKey(5), expired: testKey(6), revoked: testKey(7) };
    pair(keys.active);
    pair(keys.expired, 1);
    const { id } = pair(keys.revoked);
    t.clock.advance(86_400_000);
    remote.devices.revoke(id, 'local-desktop');
    const seen: Record<string, unknown> = {};
    for (const [name, key] of Object.entries(keys)) {
      const socket = openSocket({ port, origin });
      await socket.opened;
      socket.ws.send(recorded(key));
      const answer = await socket.message();
      await turns();
      const waits = socket.ws.readyState === socket.ws.OPEN;
      t.clock.advance(5_000);
      seen[name] = { bytes: answer?.length, waits, ended: await socket.ended };
    }
    expect(seen.active).toMatchObject({ waits: true, ended: BARE });
    expect(seen.expired).toEqual(seen.active);
    expect(seen.revoked).toEqual(seen.active);
    // Each of the two still counts as a bad handshake, once.
    await until(() => count('remote.handshake_failed') === 2);
  });

  it('the owner of the key hears the reason, inside the channel and nowhere else', async () => {
    const { remote, phone, pair } = await start();
    const [gone, old] = [testKey(5), testKey(6)];
    const { id } = pair(gone);
    pair(old, 1);
    const open = await connected(phone(gone));
    await works(open);
    remote.devices.revoke(id, 'local-desktop');
    expect(JSON.parse(await open.hear())).toEqual({ refused: 'revoked' });
    expect(await open.ended).toEqual(BARE);
    t.clock.advance(86_400_000);
    expect(await turnedAway(phone(gone))).toEqual({ word: { refused: 'revoked' }, ended: BARE });
    expect(await turnedAway(phone(old))).toEqual({ word: { refused: 'expired' }, ended: BARE });
    expect(await connect(phone(testKey(8)))).toEqual(BARE);
  });

  it('a device that was renewed between its two messages comes in', async () => {
    const { remote, phone, pair } = await start();
    const key = testKey(5);
    const { id } = pair(key, 1);
    t.clock.advance(86_400_000);
    const back = await connected(phone(key));
    remote.devices.renew(id, 30, 'local-desktop');
    await works(back);
  });
});

describe('R4790: strangers while a pairing is open', () => {
  it('holds eight channels that claimed nothing, and the newest gets in', async () => {
    const { phone, code, clients } = await start();
    code();
    const strangers: Phone[] = [];
    for (let i = 0; i < 12; i += 1) {
      const one = await connected(phone(testKey(20 + i)));
      await works(one);
      strangers.push(one);
    }
    expect(clients.filter(({ ended }) => !ended)).toHaveLength(8);
    expect(await strangers[0]?.ended).toEqual({ code: 4429, reason: '' });
  });

  it('holds three of one address, and a phone that claimed is not one of them', async () => {
    const { remote, phone, code, clients } = await start(behindTunnel);
    const { url } = code();
    const first = await connected(phone(testKey(5), from('203.0.113.9')));
    await works(first);
    const id = clients[0]?.clientId ?? '';
    const peer = remote.connections.peerOf(id);
    if (!peer) throw new Error('no peer');
    remote.pairing.claim({ token: tokenOf(url), name: 'Phone', platform: 'ios' }, peer);
    remote.connections.claimed(id);
    code();
    const all: Phone[] = [];
    for (let i = 0; i < 5; i += 1) {
      const one = await connected(phone(testKey(20 + i), from('203.0.113.9')));
      await works(one);
      all.push(one);
    }
    const other = await connected(phone(testKey(30), from('203.0.113.10')));
    await works(other);
    expect(clients.map(({ ended }) => ended)).toEqual([
      false,
      true,
      true,
      false,
      false,
      false,
      false,
    ]);
  });
});
