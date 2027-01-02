import { createServer, request, type IncomingMessage, type Server } from 'node:http';
import type { Socket } from 'node:net';
import { afterEach, beforeEach, expect, it } from 'vitest';
import { keyPairFrom } from '@koda/noise';
import { FakeClock } from '../kernel';
import { settleOnClock } from '../kernel/testing';
import { migratedTestDb, type MigratedTestDb } from '../db/testing';
import { testKey } from './testing';
import { ask, connected, freePort, serverRig } from './testing-server';

/**
 * A phone that comes in through `tailscale serve` at a port of its own (L24 §5.1, §5.3). The proxy does
 * what the one of Tailscale does after the TLS: it keeps `Host` and `Origin`, and says who came.
 */

const ORIGIN = 'https://desk.tail1234.ts.net:8443';
const HOST = 'desk.tail1234.ts.net:8443';
let t: MigratedTestDb;
const ends: (() => Promise<unknown>)[] = [];
beforeEach(() => {
  t = migratedTestDb();
});
afterEach(async () => {
  for (const end of ends.splice(0).reverse()) await end();
  t.close();
});

function forwarded({ headers }: IncomingMessage) {
  return {
    ...headers,
    'x-forwarded-host': headers.host,
    'x-forwarded-proto': 'https',
    'x-forwarded-for': '100.101.102.103',
    'tailscale-user-login': 'somebody@example.com',
    'tailscale-user-name': 'Somebody',
    'tailscale-user-profile-pic': 'https://example.com/a.png',
    'tailscale-headers-info': 'https://tailscale.com/s/serve-headers',
  };
}
async function proxyTo(target: number): Promise<number> {
  const options = (asked: IncomingMessage) => ({
    ...{ host: '127.0.0.1', port: target, method: asked.method, path: asked.url },
    headers: forwarded(asked),
  });
  const sockets = new Set<Socket>();
  const server: Server = createServer((asked, answer) => {
    asked.pipe(
      request(options(asked), (got) => {
        answer.writeHead(got.statusCode ?? 502, got.rawHeaders);
        got.pipe(answer);
      }),
    );
  });
  server.on('connection', (socket) => sockets.add(socket));
  server.on('upgrade', (asked: IncomingMessage, client) => {
    const going = request(options(asked));
    going.on('upgrade', (got, core, head) => {
      const lines = got.rawHeaders.flatMap((name, at, all) =>
        at % 2 === 0 ? [`${name}: ${all[at + 1] ?? ''}`] : [],
      );
      client.write(`HTTP/1.1 101 Switching Protocols\r\n${lines.join('\r\n')}\r\n\r\n`);
      client.write(head);
      core.pipe(client).pipe(core);
      core.on('error', () => client.destroy());
      client.on('error', () => core.destroy());
    });
    going.on('response', (got) => {
      client.end(`HTTP/1.1 ${String(got.statusCode)} No\r\nContent-Length: 0\r\n\r\n`);
    });
    going.end();
  });
  const port = await freePort();
  await new Promise<void>((resolve) => server.listen(port, '127.0.0.1', resolve));
  ends.push(() => {
    sockets.forEach((socket) => socket.destroy());
    return new Promise((resolve) => server.close(resolve));
  });
  return port;
}

it('L24 AC 42: a phone opens the app and its connection through the proxy, at the port in the address', async () => {
  const rig = await serverRig(t, {
    values: { reach: 'tailscale' },
    tailnet: {
      up: () => Promise.resolve(ORIGIN),
      obstacle: () => Promise.resolve(undefined),
      check: () => Promise.resolve(true),
      down: () => Promise.resolve(),
    },
  });
  const { remote, secrets } = rig;
  ends.push(async () => {
    if (t.clock instanceof FakeClock)
      await settleOnClock(t.clock, remote.shutdown(), { horizonMs: 1_000 });
  });
  await remote.enable('local-desktop');
  const port = await proxyTo(rig.port);
  const get = (path: string, host: string) =>
    ask(port, `GET ${path} HTTP/1.1\r\nHost: ${host}\r\nConnection: close\r\n\r\n`);
  expect(await get('/pair', HOST)).toContain(' 200 ');
  // The name alone is the address of whatever the user has at the first port.
  expect(await get('/pair', 'desk.tail1234.ts.net')).toContain(' 421 ');

  const key = testKey(5);
  const { url } = remote.startPairing({ scopes: ['read'] }, 'local-desktop');
  expect(url.startsWith(`${ORIGIN}/pair#`)).toBe(true);
  const token = new URLSearchParams(new URL(url).hash.slice(1)).get('t') ?? '';
  const peer = { key: key.publicKey, handshakeHash: new Uint8Array(32), source: null };
  const claim = { token, name: 'Phone', platform: 'ios' as const };
  const { pairingId } = remote.pairing.claim(claim, peer);
  remote.pairing.approve({ pairingId, scopes: ['read'], expiresInDays: 30 }, 'local-desktop');

  const coreKey = keyPairFrom(
    Buffer.from(secrets.stored.get('core_static_key') ?? '', 'base64url'),
  ).publicKey;
  const phone = { port, origin: ORIGIN, key, coreKey };
  const device = await connected(phone);
  device.say('x');
  expect(await device.hear()).toBe('x');
  device.close();
  await device.ended;
  // Who Tailscale says it is opens nothing: another page of the tailnet has the same words.
  const upgrade = (origin: string) =>
    ask(
      port,
      [
        ...['GET /rpc HTTP/1.1', `Host: ${HOST}`, `Origin: ${origin}`, 'Upgrade: websocket'],
        ...['Connection: Upgrade', 'Sec-WebSocket-Version: 13'],
        ...['Sec-WebSocket-Key: AAAAAAAAAAAAAAAAAAAAAA==', '', ''],
      ].join('\r\n'),
    );
  expect(await upgrade('https://desk.tail1234.ts.net')).toContain(' 403 ');
});
