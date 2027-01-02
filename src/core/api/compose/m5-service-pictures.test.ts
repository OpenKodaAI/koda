import { expect, it, vi } from 'vitest';
import type * as Tools from '../../tools';
import { testKernel } from '../../kernel/testing';
import type { GuardedFetch } from '../../provider-net';
import type { Kernel } from './types';
import { serviceCardBuilder, type ServiceCardDeps } from './m5-service-cards';

const bound = vi.hoisted(() => vi.fn());
vi.mock('../../tools', async (load) => ({
  ...(await load<typeof Tools>()),
  bindToolImage: bound,
}));
const png = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+a7ioAAAAASUVORK5CYII=',
  'base64',
);
const blob = (n: number) => `blb_${String(n).padStart(64, '0')}`;
const STEP = 'stp_01JF0000000000000000000001';
const ACCOUNT = 'acc_01JF0000000000000000000001';
const answer = (body: Uint8Array, status = 200) =>
  ({ status, body }) as Awaited<ReturnType<GuardedFetch['fetch']>>;

function setup(fetch: GuardedFetch['fetch']) {
  const k = testKernel();
  let count = 0;
  const put = vi.fn(() => Promise.resolve({ id: blob((count += 1)) }));
  const deps = {
    blobs: { put },
    media: { image: vi.fn(() => Promise.resolve({ data: png, mime: 'image/png' })) },
    guarded: () => ({ fetch }),
    redact: (value: unknown) => value,
    runnable: () => () => true,
  } as unknown as ServiceCardDeps;
  const shown = serviceCardBuilder(k as unknown as Kernel, deps);
  const call = { stepId: STEP, sessionId: 'ses_1', runId: 'run_1', agentId: 'agt_1' } as never;
  const show = (integrationId: string, tool: string, value: unknown) =>
    shown({
      ...{ integrationId, tool, value, call, args: {}, accountId: ACCOUNT },
      signal: new AbortController().signal,
    });
  return { k, put, deps, show };
}
const video = (id: string, host: string) => ({
  id,
  snippet: { title: id, thumbnails: { medium: { url: `https://${host}/${id}.png` } } },
});

it('L03 AC 60: loads the picture of a service from its own host, and leaves another one to a click', async () => {
  const fetch = vi.fn<GuardedFetch['fetch']>(() => Promise.resolve(answer(png)));
  const { show, put } = setup(fetch);
  const { card } = await show('youtube', 'get_video', {
    items: [video('v1', 'i.ytimg.com'), video('v2', 'tracker.example')],
  });
  expect(fetch.mock.calls.map(([consumer, url]) => [consumer, url])).toEqual([
    ['image-proxy', 'https://i.ytimg.com/v1.png'],
  ]);
  expect(put).toHaveBeenCalledWith(png, { kind: 'tool_result', id: STEP }, { mime: 'image/png' });
  expect(card?.items[0]).toMatchObject({ image: `koda-blob://${blob(1)}` });
  expect(card?.items[0]).not.toHaveProperty('remoteImage');
  expect(card?.items[1]).toMatchObject({ remoteImage: { host: 'tracker.example' } });
  expect(card?.items[1]).not.toHaveProperty('image');
});

it('L03 AC 60: a slow, missing or wrong picture does not hold or end the answer', async () => {
  const fetch = vi.fn<GuardedFetch['fetch']>((_consumer, url, options) => {
    if (url.includes('gone')) return Promise.resolve(answer(png, 404));
    if (url.includes('page')) return Promise.resolve(answer(Buffer.from('<html>')));
    return new Promise((_resolve, reject) =>
      options?.signal?.addEventListener('abort', () => reject(new Error('aborted'))),
    );
  });
  const { k, show, put } = setup(fetch);
  const done = show('youtube', 'get_video', {
    items: ['gone', 'page', 'slow'].map((id) => video(id, 'i.ytimg.com')),
  });
  await vi.waitFor(() => expect(fetch).toHaveBeenCalledTimes(3));
  k.clock.advance(4_000);
  const { card } = await done;
  expect(card?.items.map(({ remoteImage }) => remoteImage?.host)).toEqual(
    Array.from({ length: 3 }, () => 'i.ytimg.com'),
  );
  expect(put).not.toHaveBeenCalled();
});

it('L08 AC 48: a picture inside an answer goes beside its text, for the model and for the person', async () => {
  const { show, deps } = setup(() => Promise.reject(new Error('no request')));
  const data = png.toString('base64');
  const parts = [
    { type: 'image', data, mimeType: 'image/png' },
    { type: 'image', data: Buffer.from('not a picture').toString('base64'), mimeType: 'image/png' },
  ];
  const { value, card } = await show('blender', 'look', parts);
  expect(JSON.stringify(value)).not.toContain(data);
  expect(value).toEqual([{ type: 'image', mimeType: 'image/png' }, parts[1]]);
  expect(deps.media.image).toHaveBeenCalledOnce();
  expect(bound).toHaveBeenCalledOnce();
  expect(card).toMatchObject({
    integrationId: 'blender',
    items: [{ title: 'Blender', media: 'image', image: `koda-blob://${blob(1)}` }],
  });

  // A server that is no integration has no card, and its picture reaches the model the same way.
  const other = await show(null as never, 'look', parts);
  expect(other).not.toHaveProperty('card');
  expect(JSON.stringify(other.value)).not.toContain(data);
  expect(bound).toHaveBeenCalledTimes(2);
});
