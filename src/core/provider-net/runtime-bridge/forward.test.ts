import { once } from 'node:events';
import { Agent, request } from 'node:http';
import { createServer, Server, type Socket } from 'node:net';
import { duplexPair, type Duplex } from 'node:stream';
import { expect, it, onTestFinished, vi } from 'vitest';
import { testKernel } from '../../kernel/testing';
import { sendRuntimeRequest } from './client';
import { listenRuntimeBridge } from './listener';
import { decode, mac, proof, readBounded, type Identity } from './proof';

async function peer(seed = 1) {
  const { clock, ids } = testKernel(seed);
  const sockets = new Set<Socket>();
  let accept: ((stream: Duplex) => void) | undefined;
  const host = createServer((socket) => {
    sockets.add(socket);
    socket.once('close', () => sockets.delete(socket));
    if (accept) accept(socket);
    else socket.destroy();
  });
  host.listen(0, '127.0.0.1');
  await once(host, 'listening');
  onTestFinished(async () => {
    for (const socket of sockets) socket.destroy();
    await new Promise<void>((resolve) => host.close(() => resolve()));
  });
  const address = host.address();
  if (!address || typeof address === 'string') throw new Error('missing test forward');
  const endpoint = { port: address.port };
  const current = vi.fn(() => true);
  const handle = vi.fn(async () => 'ok');
  const rejected = vi.fn();
  const crossSession = vi.fn();
  let n = seed;
  const random = (size: number) => Buffer.alloc(size, n++);
  const observe = vi.spyOn(Server.prototype, 'listen');
  let listeners = 0;
  const listener = await listenRuntimeBridge({
    clock,
    random,
    rejected,
    crossSession,
    handle,
    processId: ids.next('prc'),
    namespace: 'test',
    forward: {
      endpoint,
      current,
      signal: new AbortController().signal,
      attach: (receive) => {
        accept = receive;
      },
    },
  }).finally(() => {
    listeners = observe.mock.calls.length;
    observe.mockRestore();
  });
  onTestFinished(listener.close);
  const call = () =>
    sendRuntimeRequest(
      { clock, endpoint, random, token: listener.token },
      '/mcp',
      Buffer.from('{}'),
    );
  return {
    endpoint,
    listener,
    clock,
    call,
    handle,
    current,
    rejected,
    crossSession,
    listeners,
    accept,
  };
}

function connection(port: number) {
  const agent = new Agent({ keepAlive: true, maxSockets: 1 });
  onTestFinished(() => agent.destroy());
  return (path: string, body?: unknown, headers: Record<string, string> = {}) =>
    new Promise<{ status: number | undefined; data: string }>((resolve, reject) => {
      const req = request(
        { host: '127.0.0.1', port, agent, path, headers, method: 'POST' },
        (res) => {
          void readBounded(res, 1024).then((data) => {
            if (body === undefined) req.destroy();
            resolve({ status: res.statusCode, data: data.toString() });
          }, reject);
        },
      );
      req.on('error', reject);
      if (body === undefined) req.flushHeaders();
      else req.end(JSON.stringify(body));
    });
}

async function challenge(port: number, identity: Identity) {
  const post = connection(port);
  const nonceC = Buffer.alloc(32, 1);
  const hello = await post('/challenge', {
    v: 1,
    role: 'client',
    nonceC: nonceC.toString('base64url'),
  });
  const { nonceS } = JSON.parse(hello.data);
  const pair = { nonceC, nonceS: Buffer.from(nonceS, 'base64url') };
  const result = await post('/proof', { proofC: proof(identity, pair, 'client') });
  return {
    post,
    status: result.status,
    auth: mac(identity, pair, 'req', '/mcp', Buffer.from('{}')),
  };
}

it('L05 AC 22, L05 AC 36 accepts a proved forward without listening on a second desktop endpoint', async () => {
  const f = await peer();
  expect(f.listener.port).toBe(f.endpoint.port);
  expect(f.listeners).toBe(0);
  expect((await f.call()).toString()).toBe('ok');
  expect(f.handle).toHaveBeenCalledOnce();
  await f.listener.close();
  await expect(f.call()).rejects.toMatchObject({ code: 'runtime.hook_unreachable' });
  expect(f.handle).toHaveBeenCalledOnce();
  expect(f.clock.pendingTimers()).toBe(0);
});

it('L05 AC 22 rejects a forwarded bearer at headers without waiting for any tool body', async () => {
  const f = await peer();
  const post = connection(f.endpoint.port);
  expect(
    (
      await post('/mcp', undefined, {
        authorization: 'Bearer ' + f.listener.token,
        'content-length': '4096',
      })
    ).status,
  ).toBe(401);
  expect(f.handle).not.toHaveBeenCalled();
  expect((await f.call()).toString()).toBe('ok');
});

it('L05 AC 22, L05 AC 36 rejects 100 stale signatures in one audit interval and continues serving the owner', async () => {
  const f = await peer();
  const owner = decode(f.listener.token);
  const first = await challenge(f.endpoint.port, owner);
  expect((await first.post('/mcp', {}, { 'x-koda-auth': first.auth })).status).toBe(200);
  for (let i = 0; i < 100; i++) {
    const next = await challenge(f.endpoint.port, owner);
    expect((await next.post('/mcp', {}, { 'x-koda-auth': first.auth })).status).toBe(401);
  }
  expect(f.rejected).toHaveBeenCalledExactlyOnceWith(1);
  expect(f.crossSession).not.toHaveBeenCalled();
  expect((await f.call()).toString()).toBe('ok');
  expect(f.handle).toHaveBeenCalledTimes(2);
});

it('L05 AC 22 distinguishes an ordinary rejection from a proof belonging to another live process', async () => {
  const f = await peer();
  const other = await peer(200);
  const owner = decode(f.listener.token);
  const foreign = { ...owner, key: decode(other.listener.token).key };
  expect((await challenge(f.endpoint.port, { ...owner, key: Buffer.alloc(32, 99) })).status).toBe(
    401,
  );
  expect(f.crossSession).not.toHaveBeenCalled();
  expect((await challenge(f.endpoint.port, foreign)).status).toBe(401);
  expect(f.crossSession).toHaveBeenCalledOnce();
  expect(other.crossSession).not.toHaveBeenCalled();
  expect(f.handle).not.toHaveBeenCalled();
});

it('L05 AC 36 suppresses a result if forward ownership changes while deciding', async () => {
  const f = await peer();
  f.handle.mockImplementationOnce(async () => {
    f.current.mockReturnValue(false);
    return 'allowed';
  });
  await expect(f.call()).rejects.toMatchObject({ code: 'runtime.hook_unreachable' });
  expect(f.handle).toHaveBeenCalledOnce();
});

it('L05 AC 36 accepts the challenge on a plain channel stream with no network endpoint of its own', async () => {
  const f = await peer();
  const [server, client] = duplexPair();
  onTestFinished(() => {
    server.destroy();
    client.destroy();
  });
  if (!f.accept) throw new Error('Expected a private stream receiver');
  f.accept(server);
  const hello = JSON.stringify({
    v: 1,
    role: 'client',
    nonceC: Buffer.alloc(32, 3).toString('base64url'),
  });
  const response = once(client, 'data');
  client.write(
    'POST /challenge HTTP/1.1\r\nHost: 127.0.0.1\r\nContent-Length: ' +
      hello.length +
      '\r\n\r\n' +
      hello,
  );
  const [chunk] = await response;
  expect(String(chunk).startsWith('HTTP/1.1 200')).toBe(true);
  await f.listener.close();
  expect(server.destroyed).toBe(true);
  expect(f.clock.pendingTimers()).toBe(0);
});

it('L05 AC 22, L24b AC 80: silent streams end after one second, and the oldest gives way to a new one', async () => {
  const f = await peer();
  const streams = Array.from({ length: 61 }, () => duplexPair());
  onTestFinished(() => {
    for (const stream of streams.flat()) stream.destroy();
  });
  if (!f.accept) throw new Error('Expected a private stream receiver');
  for (const [server] of streams) f.accept(server);
  f.clock.advance(999);
  expect(streams.map(([server]) => server.destroyed)).toEqual([
    true,
    ...Array.from({ length: 60 }, () => false),
  ]);
  // With all of them open, the real one still gets through.
  expect((await f.call()).toString()).toBe('ok');
  const closed = Promise.all(streams.slice(2).map(([server]) => once(server, 'close')));
  f.clock.advance(1);
  await closed;
  expect(f.rejected).toHaveBeenCalledExactlyOnceWith(1);
  expect((await f.call()).toString()).toBe('ok');
  expect(f.handle).toHaveBeenCalledTimes(2);
});
