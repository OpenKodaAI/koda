import { EventEmitter } from 'node:events';
import { Readable } from 'node:stream';
import { beforeEach, expect, it, vi } from 'vitest';
import { openUrl } from './electron';
import { fetchSmall } from './fetch';

const web = vi.hoisted(() => ({ request: vi.fn() }));
vi.mock('electron', () => ({
  app: {},
  autoUpdater: {},
  net: { request: web.request },
  session: { fromPartition: () => ({ setProxy: () => Promise.resolve() }) },
}));

/** One answer of the network: its number, and a body that the test feeds. */
let body: Readable & { statusCode?: number };
let request: EventEmitter & { abort: ReturnType<typeof vi.fn> };
beforeEach(() => {
  body = new Readable({ read: () => undefined });
  request = Object.assign(new EventEmitter(), {
    setHeader: () => undefined,
    abort: vi.fn(),
    end: () => queueMicrotask(() => request.emit('response', body)),
  });
  web.request.mockReturnValue(request);
});
const get = () =>
  fetchSmall(openUrl, 'https://koda.test/stable.yml', 100, new AbortController().signal);
/** What a stream does after `destroy(error)`: the listeners hear it a moment later. */
const broken = () => new Promise<void>((resolve) => body.once('close', resolve));

it('L29 §5.5: an answer that is refused by its number ends, and a break in its body is no crash', async () => {
  body.statusCode = 404;
  await expect(get()).rejects.toMatchObject({ status: 404 });
  expect(request.abort).toHaveBeenCalledOnce();
  body.destroy(new Error('net::ERR_CONNECTION_RESET'));
  await broken();
});

it('L29 §5.5: reads the body of a 200 to its end, and tells a break in the middle', async () => {
  body.statusCode = 200;
  const whole = get();
  body.push('version: 1.0.0');
  body.push(null);
  expect((await whole).toString()).toBe('version: 1.0.0');

  body = Object.assign(new Readable({ read: () => undefined }), { statusCode: 200 });
  const cut = get();
  body.push('version:');
  body.destroy(new Error('net::ERR_CONNECTION_RESET'));
  await expect(cut).rejects.toThrow('ERR_CONNECTION_RESET');
});
