import { createServer, connect, type Socket } from 'node:net';
import { afterEach, expect, it, vi } from 'vitest';
import { ownPorts } from '../kernel';
import {
  listenLoopback,
  type LoopbackRequest,
  type LoopbackResponse,
  type LoopbackServer,
} from './loopback-http';

const LIMITS = { headerBytes: 16_384, requestMs: 400, connections: 4 };
const servers: LoopbackServer[] = [];
const sockets: Socket[] = [];
afterEach(async () => {
  for (const socket of sockets.splice(0)) socket.destroy();
  for (const server of servers.splice(0)) await server.close();
});

type Handle = (request: LoopbackRequest) => Promise<LoopbackResponse>;
async function serve(handle: Handle, limits = LIMITS): Promise<LoopbackServer> {
  const server = await listenLoopback(0, handle, limits);
  if (!server) throw new Error('no port');
  servers.push(server);
  return server;
}

/** Sends raw text and gives everything the server wrote until it closed the connection. */
function raw(port: number, text: string, keep?: (socket: Socket) => void): Promise<string> {
  return new Promise((resolve) => {
    let got = '';
    const socket = connect(port, '127.0.0.1', () => {
      socket.write(text);
      keep?.(socket);
    });
    sockets.push(socket);
    socket.on('data', (chunk) => (got += chunk.toString()));
    socket.on('error', () => undefined);
    socket.on('close', () => resolve(got));
  });
}
const head = (extra: string, first = 'POST /hooks/x HTTP/1.1') =>
  `${first}\r\nHost: 127.0.0.1\r\n${extra}\r\n`;
const ok = (): Promise<LoopbackResponse> => Promise.resolve({ status: 200 });

it('L18 §5.5: gives the raw bytes twice, joins repeated headers and closes after its answer', async () => {
  const server = await serve(async ({ method, path, headers, read }) => {
    const [first, second] = [await read(64), await read(1)];
    const body = Buffer.from(first ?? []).toString();
    return {
      status: 202,
      body: JSON.stringify({ method, path, x: headers['x-a'], body, same: first === second }),
    };
  });
  const got = await raw(
    server.port,
    head('X-A: 1\r\nX-A: 2\r\nContent-Length: 5\r\n').replace('/x', '/x?q=1') + 'häy\n',
  );
  expect(got).toMatch(/^HTTP\/1\.1 202 /);
  expect(got.toLowerCase()).toContain('connection: close');
  expect(got.toLowerCase()).not.toMatch(/server:|x-powered-by|date:/);
  expect(JSON.parse(got.split('\r\n\r\n')[1] ?? '')).toEqual({
    method: 'POST',
    path: '/hooks/x?q=1',
    x: '1, 2',
    body: 'häy\n',
    same: true,
  });
  expect(await server.post('/a', { 'x-a': 'b' }, 'x')).toBe(202);
});

it('L18 §5.5: a slow header and a slow body end at the time limit', async () => {
  const handle = vi.fn<Handle>(async ({ read }) => ({ status: (await read(10)) ? 200 : 413 }));
  const server = await serve(handle);
  expect(await raw(server.port, 'POST / HTTP/1.1\r\nHost: a\r\nX-Slow')).toMatch(
    /^HTTP\/1\.1 408 /,
  );
  expect(handle).not.toHaveBeenCalled();
  expect(await raw(server.port, head('Content-Length: 9\r\n') + 'a')).toMatch(/^HTTP\/1\.1 408 /);
});

it('L18 §5.5: an endless body stops at the limit and does not hold the socket', async () => {
  const server = await serve(async ({ read }) => ({ status: (await read(1_000)) ? 200 : 413 }));
  let sent = 0;
  const got = await raw(server.port, head('Transfer-Encoding: chunked\r\n'), (socket) => {
    const push = () => {
      if (socket.destroyed) return;
      sent += 500;
      socket.write(`1f4\r\n${'a'.repeat(500)}\r\n`, () => setImmediate(push));
    };
    push();
  });
  expect(got === '' || got.startsWith('HTTP/1.1 413 ')).toBe(true);
  expect(sent).toBeGreaterThan(1_000);
});

it('L18 §5.5: a wrong or repeated length is refused', async () => {
  const handle = vi.fn<Handle>(async ({ read }) => ({
    status: 200,
    body: Buffer.from((await read(100)) ?? []).toString(),
  }));
  const server = await serve(handle);
  // Shorter than the body: the rest is a second request, which is never served.
  const short = await raw(server.port, head('Content-Length: 2\r\n') + 'ab' + head(''));
  expect(short.match(/HTTP\/1\.1/g)).toHaveLength(1);
  expect(short.endsWith('ab')).toBe(true);
  handle.mockClear();
  for (const extra of [
    'Content-Length: x\r\n',
    'Content-Length: 1\r\nContent-Length: 2\r\n',
    'Host: b\r\n',
  ])
    expect(await raw(server.port, head(extra) + 'a')).toMatch(/^HTTP\/1\.1 400 /);
  expect(handle).not.toHaveBeenCalled();
});

it('L18 §5.5: an upgrade, a tunnel and a continue never reach the handler', async () => {
  const handle = vi.fn<Handle>(ok);
  const server = await serve(handle);
  const upgrade = 'Connection: Upgrade\r\nUpgrade: websocket\r\n';
  expect(await raw(server.port, head(upgrade))).toMatch(/^HTTP\/1\.1 404 /);
  expect(await raw(server.port, head('', 'CONNECT a:1 HTTP/1.1'))).toMatch(/^HTTP\/1\.1 404 /);
  const expecting = 'Expect: 100-continue\r\nContent-Length: 1\r\n';
  expect(await raw(server.port, head(expecting))).toMatch(/^HTTP\/1\.1 417 /);
  expect(await raw(server.port, head(`X-Big: ${'a'.repeat(20_000)}\r\n`))).toMatch(
    /^HTTP\/1\.1 431 /,
  );
  expect(handle).not.toHaveBeenCalled();
  const offer =
    'Connection: Upgrade, HTTP2-Settings\r\nUpgrade: h2c\r\nHTTP2-Settings: AAEAAEAA\r\n';
  expect(await raw(server.port, head(offer))).toMatch(/^HTTP\/1\.1 200 /);
  expect(handle).toHaveBeenCalledOnce();
});

it('L18 §5.5: a handler that throws answers 500 and says nothing', async () => {
  const server = await serve(() => Promise.reject(new Error('secret')));
  const got = await raw(server.port, head(''));
  expect(got).toMatch(/^HTTP\/1\.1 500 /);
  expect(got).not.toContain('secret');
});

it('L18 §5.5: connections over the cap are dropped', async () => {
  const server = await serve(() => new Promise(() => undefined), { ...LIMITS, requestMs: 5_000 });
  const held = Array.from({ length: 4 }, () => raw(server.port, head('')));
  await vi.waitFor(async () => expect(await raw(server.port, head(''))).toBe(''));
  await server.close();
  expect(await Promise.all(held)).toEqual(['', '', '', '']);
});

it('L18 §6: a taken port gives null; close frees it with a request open', async () => {
  const server = await serve(() => new Promise(() => undefined), { ...LIMITS, requestMs: 5_000 });
  expect(await listenLoopback(server.port, ok, LIMITS)).toBeNull();
  expect(ownPorts()).toContain(server.port);
  const open = raw(server.port, head(''));
  await vi.waitFor(() => expect(sockets.at(-1)?.connecting).toBe(false));
  await server.close();
  await server.close();
  expect(await open).toBe('');
  expect(ownPorts()).not.toContain(server.port);
  await new Promise<void>((resolve, reject) => {
    const next = createServer().once('error', reject);
    next.listen(server.port, '127.0.0.1', () => next.close(() => resolve()));
  });
});
