import { once } from 'node:events';
import { testKernel } from '../../kernel/testing';
import { it, expect, vi, onTestFinished } from 'vitest';
import { listenRuntimeBridge } from './listener';
it('L05 AC 8, L05 AC 36 authenticates each direct request and rate limits rejection audit', async () => {
  const { clock, ids } = testKernel();
  let n = 1;
  const rejected = vi.fn(),
    crossSession = vi.fn(),
    handle = vi.fn(async () => 'allowed');
  const b = await listenRuntimeBridge({
    clock,
    random: (size) => Buffer.alloc(size, n++),
    processId: ids.ulid(),
    rejected,
    crossSession,
    handle,
  });
  onTestFinished(() => b.close());
  const post = async (authorized: boolean) =>
    fetch(new URL('/pre-tool-use', b.url), {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        ...(authorized ? { authorization: 'Bearer ' + b.token } : {}),
      },
      body: '{}',
    });
  expect((await post(false)).status).toBe(401);
  expect((await post(false)).status).toBe(401);
  expect(rejected).toHaveBeenCalledTimes(1);
  expect(crossSession).not.toHaveBeenCalled();
  expect(handle).not.toHaveBeenCalled();
  expect((await post(true)).status).toBe(200);
  expect(handle).toHaveBeenCalledTimes(1);
  await b.close();
  await expect(post(true)).rejects.toThrow();
});
it('L05 AC 22 limits pending sockets and releases their slots after a one-second read deadline', async () => {
  const { clock, ids } = testKernel();
  const rejected = vi.fn();
  const b = await listenRuntimeBridge({
    clock,
    processId: ids.ulid(),
    random: (n) => Buffer.alloc(n, 1),
    rejected,
    crossSession: vi.fn(),
    handle: vi.fn(),
  });
  onTestFinished(() => b.close());
  const { createConnection } = await import('node:net');
  const open = () => createConnection({ host: '127.0.0.1', port: Number(b.port) });
  const sockets = Array.from({ length: 4 }, open);
  await Promise.all(sockets.map((s) => once(s, 'connect')));
  const extra = open();
  await once(extra, 'close');
  expect(rejected).toHaveBeenCalledOnce();
  const closed = Promise.all(sockets.map((s) => once(s, 'close')));
  clock.advance(1000);
  await closed;
  expect(rejected).toHaveBeenCalledOnce();
});
