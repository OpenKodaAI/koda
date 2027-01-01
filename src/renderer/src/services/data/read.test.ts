import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { KodaError } from '@koda/contracts/errors';
import { isLegacyUnavailable } from '../legacy/unavailable';
import { readQuery } from './read';
import { setDataLayerForTests } from './runtime';
import {
  createHarness,
  fixtureId,
  withoutCapabilities,
  wrapClient,
  type Harness,
  type HarnessOptions,
} from './test-harness';

const id = fixtureId('cnv', 'dm-nova');
const input = { id };
let h: Harness;
beforeEach(() => vi.useFakeTimers());
afterEach(() => {
  setDataLayerForTests(undefined);
  h.layer.dispose();
  h.core.dispose();
  vi.useRealTimers();
});

/** Every `conversations.get` takes 100 ms; `fail(n)` may turn the n-th one into an error. */
async function setup(fail: (n: number) => KodaError | undefined = () => undefined) {
  let n = 0;
  await start({
    client: ({ client }) =>
      wrapClient(client, (path, call) =>
        path === 'conversations.get'
          ? async (value) => {
              const error = fail(++n);
              await new Promise((resolve) => setTimeout(resolve, 100));
              if (error) throw error;
              return call(value);
            }
          : call,
      ),
  });
}
async function start(options: HarnessOptions) {
  h = createHarness({ target: 'web', ...options });
  setDataLayerForTests(h.layer);
  await vi.advanceTimersByTimeAsync(0);
}
let seq = 0;
const change = () =>
  h.layer.cache.applyFeedItem({ topic: 'conversations', entityId: id, op: 'upsert', seq: ++seq });
const load = () =>
  readQuery('conversations.get', input).then(
    (value) => ({ value }),
    (error: unknown) => ({ error }),
  );
const entry = () => h.layer.cache.entry('conversations.get', input);

it('L30 §5.6: a loader waits through every change that supersedes its cold read', async () => {
  await setup();
  const loading = load();
  await vi.advanceTimersByTimeAsync(1);
  change();
  await vi.advanceTimersByTimeAsync(120);
  change();
  await vi.advanceTimersByTimeAsync(400);
  expect(await loading).toMatchObject({ value: { conversation: { id } } });
  expect(entry().subscribers).toBe(0);
});

it('L30 §5.6: a loader shares the scheduled read of a mounted screen after a change', async () => {
  await setup();
  const off = h.layer.cache.subscribe('conversations.get', input, () => {});
  const loading = load();
  await vi.advanceTimersByTimeAsync(1);
  change();
  await vi.advanceTimersByTimeAsync(400);
  expect(await loading).toMatchObject({ value: { conversation: { id } } });
  expect(entry().subscribers).toBe(1);
  off();
});

it('L30 §5.6: changes that never pause cannot keep a loader waiting', async () => {
  await setup();
  let result: unknown;
  void load().then((value) => {
    result = value;
  });
  for (let i = 0; i < 40 && !result; i += 1) {
    change();
    await vi.advanceTimersByTimeAsync(60);
  }
  expect(result).toMatchObject({ value: { conversation: { id } } });
});

it('L30 §5.4: a loader waits for the retries of a transient failure', async () => {
  await setup((n) => (n === 1 ? new KodaError('core.internal', { retryable: true }) : undefined));
  const loading = load();
  await vi.advanceTimersByTimeAsync(800);
  expect(await loading).toMatchObject({ value: { conversation: { id } } });
});

it('L30 §5.6: a loader rejects with the cause the Core reported', async () => {
  await setup(() => new KodaError('conversation.not_found'));
  const loading = load();
  await vi.advanceTimersByTimeAsync(200);
  expect(await loading).toMatchObject({ error: { code: 'conversation.not_found' } });
  expect(entry().subscribers).toBe(0);
  const again = load();
  await vi.advanceTimersByTimeAsync(200);
  expect(await again).toMatchObject({ error: { code: 'conversation.not_found' } });
});

it('L30 §5.5: dropping the cache cancels a pending loader', async () => {
  await setup();
  const loading = load();
  await vi.advanceTimersByTimeAsync(1);
  h.layer.cache.clear();
  await vi.advanceTimersByTimeAsync(0);
  expect(await loading).toMatchObject({ error: { code: 'rpc.cancelled' } });
});

it('L30 §5.3: only a procedure the Core does not serve reads as unavailable', async () => {
  await start({ client: withoutCapabilities('conversations.get') });
  const loading = load();
  await vi.advanceTimersByTimeAsync(10);
  const { error } = (await loading) as { error: unknown };
  expect(isLegacyUnavailable(error)).toBe(true);
});
