import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { realTimers } from '../transport/types';
import { QueryCache } from './query-cache';
import { readQuery } from './read';
import { setDataLayerForTests } from './runtime';
import { createHarness, fixtureId, delayReplies } from './test-harness';

const id = fixtureId('cnv', 'current');
const target = { agentId: fixtureId('agt', 'rune') };
beforeEach(() => vi.useFakeTimers());
afterEach(() => vi.useRealTimers());

it.each([
  ['runtimes.list', {}, 'settings'],
  ['runtimes.capabilities', target, 'providers'],
  ['providers.subscriptionOptions', {}, 'providers'],
  ['guardrails.enforcement', target, 'guardrails'],
  ['sessions.list', { conversationId: id }, 'conversations'],
  ['conversations.list', {}, 'conversations'],
  ['conversations.get', { id }, 'conversations'],
] as const)(
  'L30 §5.6: a pending %s read does not supersede a later invalidation',
  async (path, input, topic) => {
    let release!: () => void;
    const first = new Promise<void>((resolve) => {
      release = resolve;
    });
    const call = vi
      .fn()
      .mockImplementationOnce(async () => {
        await first;
        return 'obsolete';
      })
      .mockResolvedValue('current');
    const cache = new QueryCache({ call, timers: realTimers, isAvailable: () => true });
    const off = cache.subscribe(path, input, () => {});
    const entry = cache.entry(path, input);
    cache.applyFeedItem({
      topic,
      entityId: topic === 'conversations' ? id : null,
      op: 'upsert',
      seq: 1,
    });
    expect(entry.stale).toBe(true);
    release();
    await vi.advanceTimersByTimeAsync(49);
    expect(entry.data).toBeUndefined();
    await vi.advanceTimersByTimeAsync(1);
    expect(entry.data).toBe('current');
    expect(call).toHaveBeenCalledTimes(2);
    off();
    cache.invalidate(entry);
    await vi.advanceTimersByTimeAsync(100);
    expect(call).toHaveBeenCalledTimes(2);
    expect(entry.stale).toBe(true);
  },
);

it('L30 §5.6: opening a chat while its initial read is invalidated keeps the loader usable', async () => {
  const id = fixtureId('cnv', 'dm-nova');
  const h = createHarness({
    target: 'web',
    client: ({ client }) => delayReplies(client, ['conversations.get'], 100),
  });
  setDataLayerForTests(h.layer);
  try {
    await vi.advanceTimersByTimeAsync(0);
    const loading = readQuery('conversations.get', { id });
    await vi.advanceTimersByTimeAsync(1);
    expect(h.callsTo('conversations.get')).toHaveLength(1);
    h.layer.cache.applyFeedItem({ topic: 'conversations', entityId: id, op: 'upsert', seq: 1 });
    const result = expect(loading).resolves.toMatchObject({ conversation: { id } });
    await vi.advanceTimersByTimeAsync(250);
    await result;
    const off = h.layer.cache.subscribe('conversations.get', { id }, () => {});
    await vi.advanceTimersByTimeAsync(150);
    expect(h.callsTo('conversations.get')).toHaveLength(2);
    off();
  } finally {
    setDataLayerForTests(undefined);
    h.layer.dispose();
    h.core.dispose();
  }
});
