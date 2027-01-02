import { once } from 'node:events';
import { testKernel } from '../../kernel/testing';
import { it, expect, vi, onTestFinished } from 'vitest';
import { sendRuntimeRequest } from './client';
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
async function helperBridge() {
  const { clock, ids } = testKernel();
  const rejected = vi.fn();
  let n = 1;
  const random = (size: number) => Buffer.alloc(size, n++);
  const b = await listenRuntimeBridge({
    clock,
    random,
    processId: ids.ulid(),
    helper: true,
    rejected,
    crossSession: vi.fn(),
    handle: async () => 'allowed',
  });
  onTestFinished(() => b.close());
  const endpoint = { port: Number(b.port) };
  const send = () =>
    sendRuntimeRequest({ clock, random, endpoint, token: b.token }, '/mcp', Buffer.from('{}'));
  const { createConnection } = await import('node:net');
  const open = () => createConnection({ host: '127.0.0.1', port: endpoint.port });
  return { clock, open, rejected, send };
}
it('L05 AC 22: a CLI that starts many tools at once gets an answer for each', async () => {
  const { send, rejected } = await helperBridge();
  const answers = await Promise.allSettled(Array.from({ length: 24 }, send));
  expect(answers.map((a) => a.status)).toEqual(answers.map(() => 'fulfilled'));
  expect(rejected).not.toHaveBeenCalled();
});
it('L05 AC 22: silent sockets end after a one-second read deadline, and the oldest gives way', async () => {
  const { clock, open, rejected, send } = await helperBridge();
  const sockets = Array.from({ length: 60 }, open);
  await Promise.all(sockets.map((s) => once(s, 'connect')));
  const first = sockets[0];
  if (!first) throw new Error('no socket');
  const gone = once(first, 'close');
  expect(String(await send())).toBe('allowed');
  await gone;
  expect(rejected).toHaveBeenCalledOnce();
  const closed = Promise.all(sockets.slice(1).map((s) => once(s, 'close')));
  clock.advance(1000);
  await closed;
  expect(rejected).toHaveBeenCalledOnce();
});
