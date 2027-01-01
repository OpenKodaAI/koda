import type { AddressInfo } from 'node:net';
import { createServer } from 'node:https';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { WebSocketServer, type WebSocket } from 'ws';
import {
  startConnectProxy,
  TEST_TLS,
  type ConnectProxy,
} from '../../../../test/fake-provider-http';
import { FakeClock } from '../../kernel';
import { createSocketTransport, HANDSHAKE_MS, type SocketRequest } from './socket';

const PUBLIC = '93.184.216.34';
const url = `wss://${TEST_TLS.host}/?v=10&token=canary`;
const clock = new FakeClock();
let resolver: (host: string) => Promise<string[]>;
let peer: Awaited<ReturnType<typeof startPeer>>;
let proxy: ConnectProxy;
let stop: AbortController;
const cleanups: (() => Promise<unknown> | void)[] = [];

/** A TLS WebSocket peer on loopback. Only the proxy of the test can reach it. */
async function startPeer() {
  const server = createServer({ key: TEST_TLS.key, cert: TEST_TLS.cert });
  const sockets = new WebSocketServer({ noServer: true, perMessageDeflate: true });
  const seen: { extensions: string | undefined; url: string | undefined }[] = [];
  const state = {
    mode: 'accept' as 'accept' | 'redirect' | 'silent',
    seen,
    onOpen: (_: WebSocket) => {},
  };
  server.on('upgrade', (request, socket, head) => {
    seen.push({ extensions: request.headers['sec-websocket-extensions'], url: request.url });
    if (state.mode === 'silent') return;
    if (state.mode === 'redirect') {
      socket.end('HTTP/1.1 302 Found\r\nLocation: wss://other.test/\r\nContent-Length: 0\r\n\r\n');
      return;
    }
    sockets.handleUpgrade(request, socket, head, (ws) => state.onOpen(ws));
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  return {
    state,
    port: (server.address() as AddressInfo).port,
    close: () =>
      new Promise((resolve) => {
        for (const ws of sockets.clients) ws.terminate();
        server.close(resolve);
        server.closeAllConnections();
      }),
  };
}

beforeEach(async () => {
  resolver = vi.fn(async () => [PUBLIC]);
  stop = new AbortController();
  peer = await startPeer();
  proxy = await startConnectProxy('tunnel', peer.port);
  cleanups.push(() => proxy.close(), peer.close);
});
afterEach(async () => {
  stop.abort();
  for (const cleanup of cleanups.splice(0)) await cleanup();
});

const open = (request: Partial<SocketRequest> = {}, viaProxy = true) =>
  createSocketTransport(
    {
      clock,
      resolver: (host) => resolver(host),
      proxy: viaProxy ? { httpsProxy: proxy.url } : {},
      testCa: TEST_TLS.cert,
    },
    stop.signal,
  ).open({
    url,
    origins: [`wss://${TEST_TLS.host}`],
    maxBytes: 1_024,
    signal: stop.signal,
    ...request,
  });

it('goes through the proxy to the checked address, without compression, and reads in order', async () => {
  peer.state.onOpen = (ws) => {
    ws.send('one');
    ws.send('two');
    ws.on('message', (data) => ws.send(`echo ${(data as Buffer).toString()}`));
  };
  const socket = await open();
  const reader = socket.messages[Symbol.asyncIterator]();
  expect([await reader.next(), await reader.next()].map((item) => item.value)).toEqual([
    'one',
    'two',
  ]);
  socket.send('hello');
  expect((await reader.next()).value).toBe('echo hello');
  expect(proxy.connects.map(String).join()).toContain(PUBLIC);
  expect(peer.state.seen).toMatchObject([{ extensions: undefined }]);
  socket.close(4_000);
  expect(await socket.closed).toBe(4_000);
  expect((await reader.next()).done).toBe(true);
});

it.each([
  ['ws://api.vendor.test/', 'scheme'],
  ['https://api.vendor.test/', 'scheme'],
  ['wss://api.vendor.test:8443/', 'destination'],
  ['wss://user:canary@api.vendor.test/', 'destination'],
  ['wss://evil.test/?token=canary', 'destination'],
  ['wss://api.vendor.test.evil.test/', 'destination'],
])('refuses %s before any name is resolved', async (address, detail) => {
  const error: unknown = await open({ url: address }).catch((e: unknown) => e);
  expect(error).toMatchObject({ code: 'net.ssrf_blocked', detail });
  expect(JSON.stringify(error) + String(error)).not.toContain('canary');
  expect(resolver).not.toHaveBeenCalled();
});

it('refuses a private address among the answers, also when only the second resolve has it', async () => {
  const first = await open();
  resolver = async () => [PUBLIC, '169.254.169.254'];
  await expect(open()).rejects.toMatchObject({ code: 'net.ssrf_blocked' });
  resolver = async () => ['127.0.0.1'];
  await expect(open({}, false)).rejects.toMatchObject({ code: 'net.ssrf_blocked' });
  expect(peer.state.seen).toHaveLength(1);
  first.close();
});

it('refuses a redirect and names neither the address nor the token', async () => {
  peer.state.mode = 'redirect';
  const error: unknown = await open().catch((e: unknown) => e);
  expect(error).toMatchObject({ code: 'net.ssrf_blocked', detail: 'redirect' });
  expect(JSON.stringify(error) + String(error)).not.toContain('canary');
  expect(peer.state.seen).toHaveLength(1);
});

it('closes on a message above the limit without delivering it', async () => {
  peer.state.onOpen = (ws) => ws.send('x'.repeat(1_025));
  const socket = await open();
  expect(await socket.closed).toBe(1006);
  for await (const _ of socket.messages) throw new Error('unexpected message');
});

it('stops reading while too much waits and goes on once it was read', async () => {
  let sent = 0;
  const total = 3_000;
  peer.state.onOpen = (ws) => {
    for (; sent < total; sent++) ws.send(String(sent));
    ws.close();
  };
  const socket = await open();
  await new Promise((resolve) => setImmediate(resolve));
  let read = 0;
  for await (const text of socket.messages) expect(text).toBe(String(read++));
  expect(read).toBe(total);
});

it('abort ends a pending handshake and an open socket', async () => {
  const caller = new AbortController();
  peer.state.mode = 'silent';
  const pending = open({ signal: caller.signal });
  await vi.waitFor(() => expect(peer.state.seen).toHaveLength(1));
  caller.abort();
  await expect(pending).rejects.toMatchObject({ code: 'rpc.cancelled' });

  peer.state.mode = 'accept';
  const life = new AbortController();
  const socket = await open({ signal: life.signal });
  life.abort();
  expect(await socket.closed).toBe(1006);
  expect(() => socket.send('x')).toThrow(expect.objectContaining({ code: 'net.unreachable' }));
});

it('gives up a silent handshake by the kernel clock', async () => {
  peer.state.mode = 'silent';
  const pending = open();
  await vi.waitFor(() => expect(peer.state.seen).toHaveLength(1));
  clock.advance(HANDSHAKE_MS);
  await expect(pending).rejects.toMatchObject({ code: 'net.timeout' });
});
