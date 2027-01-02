import { X509Certificate } from 'node:crypto';
import { connect as dialTls } from 'node:tls';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { Initiator, keyPairFrom, sasOf, type KeyPair } from '@koda/noise';
import { FakeClock, KodaError, isKodaError } from '../kernel';
import { settleOnClock } from '../kernel/testing';
import { fullDisk, migratedTestDb, type MigratedTestDb } from '../db/testing';
import { prologueOf } from './greeting';
import { testKey, tokenOf } from './testing';
import {
  ask,
  connect,
  connected,
  openSocket,
  random,
  turnedAway,
  serverRig,
  silent,
  turns,
  until,
  type PhoneOptions,
} from './testing-server';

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
const DAY = 86_400_000;
const scopes = ['read', 'chat'] as const;

async function start(options: Parameters<typeof serverRig>[1] = {}) {
  const rig = await serverRig(t, options);
  rigs.push(rig);
  await rig.remote.enable('local-desktop');
  const origin = rig.remote.status().urls[0] ?? '';
  const phone = (key: KeyPair, more: Partial<PhoneOptions> = {}): PhoneOptions => {
    const secret = rig.secrets.stored.get('core_static_key') ?? '';
    return { port: rig.port, origin, key, coreKey: publicOf(secret), ...more };
  };
  /** A device without the way through the sockets. */
  const pair = (key: KeyPair, days = 30) => {
    const { pairing } = rig.remote;
    const { url } = rig.remote.startPairing({ scopes: [...scopes] }, 'local-desktop');
    const peer = { key: key.publicKey, handshakeHash: random(32), source: null };
    const { pairingId } = pairing.claim(
      { token: tokenOf(url), name: 'Phone', platform: 'ios' },
      peer,
    );
    return pairing.approve({ pairingId, scopes, expiresInDays: days }, 'local-desktop');
  };
  return { ...rig, origin, phone, pair };
}
const publicOf = (secret: string) => keyPairFrom(Buffer.from(secret, 'base64url')).publicKey;
const events = (name: string) =>
  t.db.conn
    .prepare('select payload from events where name = ? order by seq')
    .pluck()
    .all(name)
    .map((text) => JSON.parse(String(text)) as Record<string, unknown>);

const upgrade = (port: number, headers: Record<string, string>) =>
  ask(
    port,
    [
      'GET /rpc HTTP/1.1',
      ...Object.entries({
        Upgrade: 'websocket',
        Connection: 'Upgrade',
        'Sec-WebSocket-Version': '13',
        'Sec-WebSocket-Key': 'AAAAAAAAAAAAAAAAAAAAAA==',
        ...headers,
      }).map(([name, value]) => `${name}: ${value}`),
      '\r\n',
    ].join('\r\n'),
  );
const statusOf = (answer: string) => Number(answer.split(' ')[1]);

describe('the gate', () => {
  it('L24 AC 2: another origin gets 403 and another host 421, also as a plain request', async () => {
    const { port, origin } = await start();
    const own = `localhost:${port.toString()}`;
    const cases: [Record<string, string>, number][] = [
      [{ Host: own, Origin: 'https://evil.example' }, 403],
      [{ Host: own }, 403],
      [{ Host: own, Origin: 'null' }, 403],
      [{ Host: own, Origin: `${origin}.evil.example` }, 403],
      [{ Host: 'attacker.example', Origin: origin }, 421],
      [{ Host: 'localhost', Origin: origin }, 421],
      [{ Origin: origin }, 421],
      // The host is looked at first, so the wrong origin of a stranger says nothing about it.
      [{ Host: 'attacker.example', Origin: 'https://evil.example' }, 421],
    ];
    for (const [headers, status] of cases) {
      const answer = await upgrade(port, headers);
      expect(statusOf(answer), JSON.stringify(headers)).toBe(status);
      expect(answer.split('\r\n\r\n')[1]).toBe('');
    }
    const plain = (host: string) => ask(port, `GET / HTTP/1.1\r\nHost: ${host}\r\n\r\n`);
    expect(statusOf(await plain('attacker.example'))).toBe(421);
    for (const host of [own, `127.0.0.1:${port.toString()}`, `[::1]:${port.toString()}`])
      expect(statusOf(await plain(host))).toBe(200);
    const twice = `GET / HTTP/1.1\r\nHost: ${own}\r\nHost: attacker.example\r\n\r\n`;
    expect(statusOf(await ask(port, twice))).toBe(421);
  });

  it('L24 AC 3: serves the shell and nothing else, and no answer opens itself to another origin', async () => {
    const { port } = await start();
    const send = (line: string, more = '') =>
      ask(port, `${line} HTTP/1.1\r\nHost: localhost:${port.toString()}\r\n${more}\r\n`);
    const evil = 'Origin: https://evil.example\r\n';
    const answers: [string, number, string][] = [
      ['GET /', 200, evil],
      ['HEAD /pair', 200, ''],
      ['GET /pair?x=1', 200, ''],
      ['GET /rpc', 404, ''],
      ['GET /../../etc/passwd', 404, ''],
      ['GET /assets/', 404, ''],
      ['OPTIONS /', 405, evil + 'Access-Control-Request-Method: POST\r\n'],
      ['OPTIONS /rpc', 405, evil],
      ['POST /', 405, 'Content-Length: 4\r\n'],
      ['nonsense', 400, ''],
      [`GET /${'a'.repeat(9_000)}`, 431, ''],
    ];
    for (const [line, status, more] of answers) {
      const answer = await send(line, more);
      expect(statusOf(answer), line.slice(0, 40)).toBe(status);
      const head = (answer.split('\r\n\r\n')[0] ?? '').toLowerCase();
      expect(head).not.toContain('access-control-allow');
      for (const name of [
        "content-security-policy: default-src 'none'",
        'x-content-type-options: nosniff',
        'x-frame-options: deny',
        'cross-origin-opener-policy: same-origin',
        'cross-origin-resource-policy: same-origin',
        'referrer-policy: no-referrer',
        'connection: close',
      ])
        expect(head, line.slice(0, 40)).toContain(name);
      // Plain HTTP on this computer: the header for TLS would be a lie.
      expect(head).not.toContain('strict-transport-security');
    }
    const bad = await upgrade(port, {
      Host: `localhost:${port.toString()}`,
      Origin: `http://localhost:${port.toString()}`,
      'Sec-WebSocket-Key': 'short',
    });
    expect(statusOf(bad)).toBe(400);
    expect(bad).toContain('X-Frame-Options: DENY');
  });

  it('L24 AC 4: who does not finish the handshake within five seconds is closed with 4401', async () => {
    const { port, origin, phone, clients } = await start();
    const mute = await silent(port);
    const half = await silent(port);
    half.socket.write('GET /rpc HTTP/1.1\r\nHost: loc');
    const quiet = openSocket({ port, origin });
    expect(await quiet.opened).toBe(true);
    // The handshake alone does not show that the owner of the key is there (R4614).
    const { remote } = rigs[0] ?? {};
    remote?.startPairing({ scopes: [...scopes] }, 'local-desktop');
    const mutePhone = await connected(phone(testKey(5)));
    const wrong = openSocket({ port, origin });
    await wrong.opened;
    wrong.ws.send(Buffer.alloc(200, 7));
    expect(await wrong.ended).toEqual({ code: 4401, reason: '' });
    const words = openSocket({ port, origin });
    await words.opened;
    words.ws.send('hello');
    expect(await words.ended).toEqual({ code: 4403, reason: '' });

    t.clock.advance(4_999);
    await turns();
    expect(quiet.ws.readyState).toBe(quiet.ws.OPEN);
    t.clock.advance(1);
    expect(await quiet.ended).toEqual({ code: 4401, reason: '' });
    expect(await mutePhone.ended).toEqual({ code: 4401, reason: '' });
    await Promise.all([mute.closed, half.closed]);
    expect(clients).toEqual([]);
  });

  it('gives a thousand silent sockets no place that a paired device needs', async () => {
    const { port, phone, pair } = await start();
    const key = testKey(5);
    pair(key);
    const first = await connected(phone(key));
    first.say('one');
    expect(await first.hear()).toBe('one');
    // They come in groups: Windows turns a crowd away that knocks at the same moment.
    const crowd: Awaited<ReturnType<typeof silent>>[] = [];
    while (crowd.length < 1_000)
      crowd.push(...(await Promise.all(Array.from({ length: 50 }, () => silent(port)))));
    let left = crowd.length;
    for (const { closed } of crowd) void closed.then(() => (left -= 1));
    await until(() => left <= 64);
    const second = await connected(phone(key));
    second.say('two');
    expect(await second.hear()).toBe('two');
    first.say('three');
    expect(await first.hear()).toBe('three');
    for (const { socket } of crowd) socket.destroy();
  }, 60_000);
});

describe('a paired device', () => {
  it('L24 AC 10: a removed device is cut at once and refused with its reason', async () => {
    const { remote, phone, pair, clients } = await start();
    const key = testKey(5);
    const { id } = pair(key);
    const device = await connected(phone(key));
    expect(device.hello).toEqual({ coreBuildId: 'build-1', contractVersion: '0.11.0' });
    device.say('x');
    await device.hear();
    expect(clients.map(({ principal }) => principal)).toEqual([`device:${id}`]);
    expect(remote.status().connections).toBe(1);

    const from = performance.now();
    remote.devices.revoke(id, 'local-desktop');
    // The API sees the end before the call is back, so no stream of the device goes on.
    expect(clients[0]?.ended).toBe(true);
    expect(remote.status().connections).toBe(0);
    expect(await device.hear()).toBe('{"refused":"revoked"}');
    expect(await device.ended).toEqual({ code: 4401, reason: '' });
    expect(performance.now() - from).toBeLessThan(1_000);
    expect(await turnedAway(phone(key))).toEqual({
      word: { refused: 'revoked' },
      ended: { code: 4401, reason: '' },
    });
    await until(() => events('remote.connection_closed').length === 1);
    expect(events('remote.connection_closed')).toMatchObject([{ deviceId: id, reason: 'revoked' }]);
  });

  it('L24 AC 10: a removed device that does not answer the close is cut all the same', async () => {
    const { remote, phone, pair } = await start();
    const key = testKey(5);
    const { id } = pair(key);
    const device = await connected(phone(key));
    device.say('x');
    await device.hear();
    device.ws.pause();
    remote.devices.revoke(id, 'local-desktop');
    t.clock.advance(1_000);
    await turns();
    device.ws.resume();
    await device.ended;
  });

  it('L24 AC 10: a device ends a minute later when its end could not be written (R5769)', async () => {
    const { phone, pair } = await start();
    const key = testKey(5);
    pair(key, 1);
    const device = await connected(phone(key));
    device.say('x');
    await device.hear();
    const room = fullDisk(t.db);
    t.clock.advance(DAY);
    room();
    t.clock.advance(60_000);
    expect(await device.hear()).toBe('{"refused":"expired"}');
  });

  it('L24 AC 10: the end of its time does the same, and renewing needs no pairing', async () => {
    const { remote, phone, pair } = await start();
    const key = testKey(5);
    const { id } = pair(key, 1);
    const device = await connected(phone(key));
    device.say('x');
    await device.hear();
    t.clock.advance(DAY);
    expect(await device.hear()).toBe('{"refused":"expired"}');
    expect(await device.ended).toEqual({ code: 4401, reason: '' });
    expect(await turnedAway(phone(key))).toMatchObject({ word: { refused: 'expired' } });
    remote.devices.renew(id, 30, 'local-desktop');
    const back = await connected(phone(key));
    back.say('again');
    expect(await back.hear()).toBe('again');
    expect(events('remote.device_expired')).toEqual([{ deviceId: id }]);
  });

  it('does not count as there because of a recorded first message', async () => {
    const { remote, phone, pair, port, origin, clients } = await start();
    const key = testKey(5);
    pair(key);
    const options = phone(key);
    const recorded = new Initiator(
      { prologue: prologueOf(origin), staticKey: key, random },
      options.coreKey,
    ).write();
    for (let i = 0; i < 4; i += 1) {
      const replay = openSocket({ port, origin });
      await replay.opened;
      replay.ws.send(recorded);
      expect(await replay.message()).toBeDefined();
    }
    expect(clients).toEqual([]);
    expect(remote.status().connections).toBe(0);
    expect(remote.devices.list()[0]?.lastSeenAt).toBeNull();
    // Four of them take none of the three places of the device.
    const real = await connected(options);
    real.say('x');
    expect(await real.hear()).toBe('x');
  });

  it('ends at a message that was repeated', async () => {
    const { phone, pair } = await start();
    const key = testKey(5);
    pair(key);
    const device = await connected(phone(key));
    const [message = new Uint8Array()] = device.transport.send(Buffer.from('x'));
    device.ws.send(message);
    await device.hear();
    device.ws.send(message);
    expect(await device.ended).toEqual({ code: 4401, reason: '' });
  });

  it('has three connections, and all devices together eight', async () => {
    const { remote, phone, pair } = await start();
    const keys = [testKey(5), testKey(6), testKey(7)];
    keys.forEach((key) => pair(key));
    const open = async (key: KeyPair) => {
      const device = await connected(phone(key));
      device.say('x');
      return Promise.race([device.hear(), device.ended.then(({ code }) => code)]);
    };
    const [a, b, c] = keys as [KeyPair, KeyPair, KeyPair];
    // A phone that comes back from a tunnel has three dead sockets here. It takes the oldest.
    const first = await connected(phone(a));
    first.say('x');
    expect(await first.hear()).toBe('x');
    expect([await open(a), await open(a), await open(a)]).toEqual(['x', 'x', 'x']);
    expect(await first.ended).toEqual({ code: 4429, reason: '' });
    expect([await open(b), await open(b), await open(b)]).toEqual(['x', 'x', 'x']);
    expect([await open(c), await open(c), await open(c)]).toEqual(['x', 'x', 4429]);
    expect(remote.status().connections).toBe(8);
  });

  it('may say 200 things at once and 50 in each second', async () => {
    const { phone, pair } = await start();
    const key = testKey(5);
    pair(key);
    const device = await connected(phone(key));
    // The first message of the handshake was one of the 200.
    for (let i = 0; i < 199; i += 1) device.say(i.toString());
    for (let i = 0; i < 199; i += 1) await device.hear();
    t.clock.advance(100);
    for (let i = 0; i < 5; i += 1) device.say('more');
    for (let i = 0; i < 5; i += 1) await device.hear();
    device.say('too many');
    expect(await device.ended).toEqual({ code: 4429, reason: '' });
  });

  it('that does not read is closed before it fills the memory, and slows nobody', async () => {
    const { phone, pair, clients } = await start();
    const keys = [testKey(5), testKey(6)] as const;
    keys.forEach((key) => pair(key));
    const slow = await connected(phone(keys[0]));
    slow.say('x');
    await slow.hear();
    const other = await connected(phone(keys[1]));
    slow.ws.pause();
    const chunk = Buffer.alloc(4 * 1024 * 1024 - 1, 97);
    const target = clients[0];
    let sent = 0;
    while (target && !target.ended && sent < 40) {
      target.socket.send(chunk);
      sent += 1;
      await turns(2);
    }
    expect(target?.ended).toBe(true);
    expect(sent * 4).toBeLessThanOrEqual(40);
    other.say('still here');
    expect(await other.hear()).toBe('still here');
    slow.ws.terminate();
  }, 60_000);
});

describe('pairing over the wire', () => {
  it('L24 AC 12: a phone that lost its connection resumes, or is the new device', async () => {
    const { remote, phone, clients } = await start();
    const key = testKey(5);
    const { url } = remote.startPairing({ scopes: [...scopes] }, 'local-desktop');
    const first = await connected(phone(key));
    first.say('hi');
    await first.hear();
    expect(clients[0]?.principal).toBe('pairing');
    const peer = remote.connections.peerOf(clients[0]?.clientId ?? '');
    if (!peer) throw new Error('no peer');
    const token = { token: tokenOf(url), name: 'Phone', platform: 'ios' } as const;
    const { pairingId, sas } = remote.pairing.claim(token, peer);
    remote.connections.claimed(clients[0]?.clientId ?? '');
    // Both screens make the digits from their own side of the handshake.
    expect(sas).toBe(sasOf(first.transport.handshakeHash));
    first.close();
    await first.ended;

    const again = await connected(phone(key));
    again.say('hi');
    await again.hear();
    expect(clients[1]?.principal).toBe('pairing');
    const back = remote.connections.peerOf(clients[1]?.clientId ?? '');
    expect(remote.pairing.watch(pairingId, back).read()).toMatchObject({ state: 'claimed', sas });
    // It waits as long as the person needs, not five seconds.
    t.clock.advance(60_000);
    await turns();
    expect(clients[1]?.ended).toBe(false);
    again.close();
    await again.ended;

    const device = remote.pairing.approve(
      { pairingId, scopes, expiresInDays: 30 },
      'local-desktop',
    );
    const asDevice = await connected(phone(key));
    asDevice.say('hi');
    await asDevice.hear();
    expect(clients[2]?.principal).toBe(`device:${device.id}`);
  });

  it('gives a stranger five seconds to claim, and counts the ones that do not', async () => {
    const { remote, phone } = await start();
    remote.startPairing({ scopes: [...scopes] }, 'local-desktop');
    const stranger = await connected(phone(testKey(8)));
    stranger.say('x');
    await stranger.hear();
    t.clock.advance(5_000);
    expect(await stranger.ended).toEqual({ code: 4401, reason: '' });
    await until(() => events('remote.handshake_failed').length === 1);
    expect(events('remote.handshake_failed')).toEqual([{ source: null, reason: 'unknown' }]);
  });

  it('refuses an unknown key while no pairing waits, and says no more than the code', async () => {
    const { phone } = await start();
    expect(await connect(phone(testKey(8)))).toEqual({ code: 4401, reason: '' });
    expect(await connect(phone(testKey(8), { coreKey: testKey(9).publicKey }))).toEqual({
      code: 4401,
      reason: '',
    });
  });

  it('closes the connection of the phone after it could read the end', async () => {
    const { remote, phone, clients } = await start();
    const { url } = remote.startPairing({ scopes: [...scopes] }, 'local-desktop');
    const first = await connected(phone(testKey(5)));
    first.say('hi');
    await first.hear();
    const id = clients[0]?.clientId ?? '';
    const peer = remote.connections.peerOf(id);
    if (!peer) throw new Error('no peer');
    const { pairingId } = remote.pairing.claim(
      { token: tokenOf(url), name: 'Phone', platform: 'ios' },
      peer,
    );
    remote.connections.claimed(id);
    remote.pairing.reject(pairingId);
    expect(clients[0]?.ended).toBe(false);
    t.clock.advance(2_000);
    expect(await first.ended).toEqual({ code: 1000, reason: '' });
  });
});

describe('sources', () => {
  const publicOrigin = 'https://koda.example.org';
  it('L24 AC 20: without the header of the tunnel eleven bad handshakes block nothing', async () => {
    const { phone, pair } = await start({ values: { reach: 'tunnel', publicOrigin } });
    const key = testKey(5);
    pair(key);
    for (let i = 0; i < 11; i += 1)
      expect(await connect(phone(testKey(20 + i)))).toEqual({ code: 4401, reason: '' });
    const device = await connected(phone(key));
    device.say('x');
    expect(await device.hear()).toBe('x');
    expect(t.db.conn.prepare('select count(*) from remote_blocks').pluck().get()).toBe(0);
  });

  it('L24 AC 20: with the header only the value that failed is blocked', async () => {
    const { phone, pair } = await start({
      values: { reach: 'tunnel', publicOrigin, tunnelClientHeader: 'X-Client-IP' },
    });
    const key = testKey(5);
    pair(key);
    const from = (address: string) => ({ headers: { 'X-Client-IP': address } });
    for (let i = 0; i < 10; i += 1)
      expect(await connect(phone(testKey(20 + i), from('203.0.113.9')))).toMatchObject({
        code: 4401,
      });
    const blocked = t.db.conn.prepare('select subject from remote_blocks').pluck();
    expect(blocked.all()).toEqual(['src:203.0.113.9']);
    // A stranger of that address is refused even while a pairing would let one in.
    rigs[0]?.remote.startPairing({ scopes: [...scopes] }, 'local-desktop');
    expect(await connect(phone(testKey(31), from('203.0.113.9')))).toMatchObject({ code: 4401 });
    await connected(phone(testKey(31), from('203.0.113.11')));
    const other = await connected(phone(key, from('203.0.113.10')));
    other.say('x');
    expect(await other.hear()).toBe('x');
    expect(events('remote.connection_opened')).toMatchObject([{ source: '203.0.113.10' }]);
    t.clock.advance(15 * 60_000);
    const later = await connected(phone(key, from('203.0.113.9')));
    later.say('x');
    expect(await later.hear()).toBe('x');
  });
});

describe('the server', () => {
  const seenBy = (port: number, servername: string) =>
    new Promise<X509Certificate>((resolve, reject) => {
      const socket = dialTls(
        { host: '127.0.0.1', port, servername, rejectUnauthorized: false },
        () => {
          const { raw } = socket.getPeerCertificate();
          socket.destroy();
          resolve(new X509Certificate(raw));
        },
      );
      socket.once('error', reject);
    });

  it('L24 AC 21: lan has one name, and another network changes neither it nor the certificate', async () => {
    const { remote, port, origin, asked, pair, phone } = await start({ values: { reach: 'lan' } });
    expect(origin).toBe(`https://desk.local:${port.toString()}`);
    expect(asked[0]).toBe('0.0.0.0');
    const before = await seenBy(port, 'desk.local');
    expect(before.subjectAltName).toBe('DNS:desk.local');
    expect(before.fingerprint256).toBe(remote.status().tls?.fingerprint);
    const key = testKey(5);
    pair(key);
    const device = await connected(phone(key));
    device.say('x');
    await device.hear();

    const states: string[] = [];
    remote.onChanged(() => states.push(remote.status().state));
    await settleOnClock(t.clock, remote.networkChanged(), { horizonMs: 1_000 });
    expect(await device.ended).toEqual({ code: 1012, reason: '' });
    expect(states).toContain('starting');
    expect(remote.status()).toMatchObject({ state: 'listening', urls: [origin] });
    expect(asked.filter((address) => address === '0.0.0.0')).toHaveLength(2);
    expect((await seenBy(port, 'desk.local')).fingerprint256).toBe(before.fingerprint256);
    const back = await connected(phone(key));
    back.say('x');
    expect(await back.hear()).toBe('x');
    expect(events('remote.server_stopped')).toEqual([{ reach: 'lan', reason: 'rebind' }]);
  });

  it('sends the header for TLS on lan, and its code names the certificate', async () => {
    const { remote } = await start({ values: { reach: 'lan' } });
    const { url } = remote.startPairing({ scopes: [...scopes] }, 'local-desktop');
    const code = new URLSearchParams(new URL(url).hash.slice(1));
    expect(code.get('f')).toBe(remote.status().tls?.fingerprint.replaceAll(':', '').toLowerCase());
    expect(code.get('v')).toBe('1');
  });

  it('changes the certificate while it runs, 30 days before its end', async () => {
    const { remote, port, secrets } = await start({ values: { reach: 'lan' } });
    const before = await seenBy(port, 'desk.local');
    for (let day = 0; day < 368; day += 1) t.clock.advance(DAY);
    await until(() => remote.status().tls?.fingerprint !== before.fingerprint256);
    const after = await seenBy(port, 'desk.local');
    expect(after.fingerprint256).toBe(remote.status().tls?.fingerprint);
    expect(after.subjectAltName).toBe('DNS:desk.local');
    expect(secrets.stored.get('tls_key')).toContain('PRIVATE KEY');
  });

  it('says why it cannot listen, keeps the setting off and starts nothing', async () => {
    const first = await start();
    const second = await serverRig(t, { values: { port: first.port } });
    rigs.push(second);
    const error: unknown = await second.remote.enable('local-desktop').catch((e: unknown) => e);
    expect(isKodaError(error) && error.code).toBe('remote.port_in_use');
    expect(second.values.enabled).toBe(false);
    expect(second.remote.status()).toMatchObject({ enabled: false, state: 'off', urls: [] });
  });

  it('shows the error of a start that nobody waits for, and tries again', async () => {
    const rig = await serverRig(t, { values: { enabled: true } });
    rigs.push(rig);
    rig.secrets.lock(true);
    await rig.remote.start();
    expect(rig.remote.status()).toMatchObject({
      enabled: true,
      state: 'error',
      error: { key: 'vault.locked' },
    });
    expect(rig.asked).toEqual([]);
    rig.secrets.lock(false);
    await rig.remote.retry();
    expect(rig.remote.status()).toMatchObject({ state: 'listening' });
    expect(rig.remote.status()).not.toHaveProperty('error');
  });

  it('keeps what worked when a change of the settings fails', async () => {
    const { remote, values, origin, port } = await start();
    const change = (input: Parameters<typeof remote.configure>[0]) =>
      remote.configure(input, 'local-desktop').then(
        () => 'done',
        (error: unknown) => (isKodaError(error) ? error.code : 'other'),
      );
    expect(await change({ reach: 'relay', relayUrl: 'https://relay.example' })).toBe(
      'remote.relay_unreachable',
    );
    expect(await change({ reach: 'tailscale' })).toBe('remote.tailscale_unavailable');
    expect(await change({ reach: 'tunnel' })).toBe('remote.invalid_origin');
    expect(await change({ publicOrigin: 'http://koda.example' })).toBe('remote.tls_required');
    expect(await change({ relayUrl: 'http://relay.example' })).toBe('remote.tls_required');
    expect(await change({ relayUrl: 'https://vps.example/koda' })).toBe('remote.invalid_origin');
    expect(await change({ publicOrigin: 'https://koda.example/path' })).toBe(
      'remote.invalid_origin',
    );
    expect(await change({ tunnelClientHeader: 'Host' })).toBe('remote.invalid_origin');
    expect(values).toMatchObject({ reach: 'local', publicOrigin: null, relayUrl: null, port });
    expect(remote.status()).toMatchObject({ state: 'listening', urls: [origin] });
    expect(await change({ deviceLifetimeDays: 7, keepAwake: true })).toBe('done');
    expect(remote.status()).toMatchObject({ deviceLifetimeDays: 7, keepAwake: true });
    expect(events('remote.server_started').length).toBe(events('remote.server_stopped').length + 1);
  });

  it('asks Tailscale for its name and removes only what it added', async () => {
    const calls: string[] = [];
    const { remote, port, phone, pair } = await start({
      values: { reach: 'tailscale' },
      tailnet: {
        up: (at) => {
          calls.push(`up ${at.toString()}`);
          return Promise.resolve('https://desk.tail1234.ts.net');
        },
        obstacle: () => Promise.resolve(undefined),
        check: () => Promise.resolve(true),
        down: () => {
          calls.push('down');
          return Promise.resolve();
        },
      },
    });
    expect(remote.status().urls).toEqual(['https://desk.tail1234.ts.net']);
    const key = testKey(5);
    pair(key);
    const device = await connected(phone(key));
    device.say('x');
    expect(await device.hear()).toBe('x');
    device.close();
    await device.ended;
    await remote.disable('local-desktop');
    expect(calls).toEqual([`up ${port.toString()}`, 'down']);
    expect(await ask(port, 'GET / HTTP/1.1\r\n\r\n')).toBe('');
  });

  it('R5313: goes off when the tailnet name is open to the internet, and says why', async () => {
    let funnel = false;
    const why = { params: { reason: 'funnel' } };
    const { remote, port } = await start({
      values: { reach: 'tailscale' },
      tailnet: {
        up: () => Promise.resolve('https://desk.tail1234.ts.net'),
        obstacle: () => Promise.resolve(undefined),
        check: () =>
          funnel
            ? Promise.reject(new KodaError('remote.tailscale_unavailable', why))
            : Promise.resolve(true),
        down: () => Promise.resolve(),
      },
    });
    const get = (more = '') =>
      ask(port, `GET / HTTP/1.1\r\nHost: desk.tail1234.ts.net\r\n${more}\r\n`);
    expect(await get()).toContain(' 200 ');
    // At once for the one who comes that way, and for everybody at the next look.
    expect(await get('Tailscale-Funnel-Request: ?1\r\n')).toContain(' 403 ');
    await remote.networkChanged();
    expect(remote.status().state).toBe('listening');
    funnel = true;
    t.clock.advance(DAY);
    await expect.poll(() => remote.status().state).toBe('error');
    expect(remote.status().error).toMatchObject({
      key: 'remote.tailscale_unavailable',
      ...why,
    });
    expect(await get()).toBe('');
  });

  it('R5310: a device comes in through its own origin alone', async () => {
    const { remote, phone, pair } = await start({
      values: { reach: 'tunnel', publicOrigin: 'https://first.example' },
    });
    const key = testKey(5);
    const { id } = pair(key);
    expect(await connected(phone(key))).toBeDefined();
    await remote.configure({ publicOrigin: 'https://second.example' }, 'local-desktop');
    // The provider of the first tunnel served the app of this phone, so it could have read its key.
    const second = phone(key, { origin: 'https://second.example' });
    expect(await connect(second)).toEqual({ code: 4401, reason: '' });
    expect(remote.view(id, 'local-desktop')).toMatchObject({ state: 'active', stranded: true });
  });

  it('ends at once and writes nothing more when the Core closes without a drain', async () => {
    const { remote, port, phone, pair, origin } = await start();
    pair(testKey(5));
    const device = await connected(phone(testKey(5)));
    device.say('x');
    await device.hear();
    const stranger = openSocket({ port, origin });
    await stranger.opened;
    remote.abandon();
    const head = t.feed.head();
    const written = t.db.conn.prepare('select count(*) from events').pluck();
    const before = written.get();
    expect(await device.ended).toMatchObject({ code: 1012 });
    await stranger.ended;
    expect(await ask(port, 'GET / HTTP/1.1\r\n\r\n')).toBe('');
    expect([t.feed.head(), written.get()]).toEqual([head, before]);
    expect(t.clock.nextDueIn()).toBeUndefined();
  });

  it.each(['shutdown', 'abandon'] as const)(
    'L01 §5.5: a code for the room of a host leaves no timer after a %s, although no server ran (R5753)',
    async (end) => {
      const { remote } = await serverRig(t);
      const expiresAt = t.clock.now() + 60_000;
      const id = 'pai_01JF0000000000000000000001';
      remote.pairing.offer({ id, tokenHash: random(32), expiresAt }, 'https://a.example', 'system');
      expect(t.clock.nextDueIn()).toBe(60_000);
      await remote[end]();
      expect(t.clock.nextDueIn()).toBeUndefined();
    },
  );

  it('leaves nothing behind when it is off', async () => {
    const { remote, port, values, phone, pair } = await start();
    pair(testKey(5));
    const device = await connected(phone(testKey(5)));
    device.say('x');
    await device.hear();
    await settleOnClock(t.clock, remote.disable('local-desktop'), { horizonMs: 1_000 });
    expect(await device.ended).toEqual({ code: 1012, reason: '' });
    expect(values.enabled).toBe(false);
    expect(remote.status()).toMatchObject({
      enabled: false,
      state: 'off',
      urls: [],
      connections: 0,
    });
    expect(t.clock.nextDueIn()).toBeUndefined();
    expect(await ask(port, 'GET / HTTP/1.1\r\n\r\n')).toBe('');
    expect(() => remote.startPairing({ scopes: ['read'] }, 'local-desktop')).toThrow(
      expect.objectContaining({ code: 'remote.disabled' }) as unknown as Error,
    );
  });
});
