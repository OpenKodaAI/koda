import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { fixtureId } from '../mock-core';
import { queryKey } from './keys';
import { CACHE_LIMITS } from './query-cache';
import { createHarness, withoutCapabilities, wrapClient } from './test-harness';

const nova = fixtureId('agt', 'nova');
const rune = fixtureId('agt', 'rune');
const noop = () => {};

const withoutAudit = withoutCapabilities('audit.list');

beforeEach(() => {
  vi.useFakeTimers();
});

afterEach(() => {
  vi.useRealTimers();
});

describe('a change that arrives while a list is read (R4745)', () => {
  /** A list of the test whose next answer waits, and counts each read. */
  async function held(items: { id: string }[][]) {
    const inputs: unknown[] = [];
    const answers: (() => void)[] = [];
    const h = createHarness({
      params: 'live=off',
      client: (core) =>
        wrapClient(core.client, (path, call) =>
          path === 'inbox.list'
            ? (input) => {
                inputs.push(input);
                const cursor = (input as { cursor?: string }).cursor;
                const index = cursor ? Number(cursor) : 0;
                const page = () => ({
                  items: items[index] ?? [],
                  nextCursor: index + 1 < items.length ? String(index + 1) : null,
                });
                return new Promise((resolve) => answers.push(() => resolve(page())));
              }
            : call,
        ),
    });
    await vi.advanceTimersByTimeAsync(0);
    const key = queryKey('inbox.list', { filter: 'all' });
    const off = h.layer.cache.subscribe('inbox.list', { filter: 'all' }, noop);
    const answer = async () => {
      answers.shift()?.();
      await vi.advanceTimersByTimeAsync(0);
    };
    const change = () =>
      h.layer.applyFeedItem({
        seq: h.layer.feedPosition + 1,
        topic: 'inbox',
        entityId: null,
        op: 'invalidate',
      });
    const ids = () =>
      h.layer.cache
        .peek(key)
        ?.snapshot.pages.flatMap((page) => (page.items as { id: string }[]).map(({ id }) => id));
    return { cache: h.layer.cache, key, inputs, answer, change, ids, off };
  }

  it.each([10, 500])(
    'the list is read again, also when the answer takes %i ms more',
    async (ms) => {
      const items = [[{ id: 'a' }]];
      const list = await held(items);
      list.change();
      await vi.advanceTimersByTimeAsync(ms);
      await list.answer();
      items[0] = [{ id: 'b' }];
      await vi.advanceTimersByTimeAsync(CACHE_LIMITS.refetchDebounceMs);
      await list.answer();
      expect(list.ids()).toEqual(['b']);
      await vi.advanceTimersByTimeAsync(1_000);
      expect(list.inputs).toHaveLength(2);
    },
  );

  it.each([
    ['before', true],
    ['after', false],
  ])('a change just %s the next page is asked for: every page is read again', async (_, first) => {
    const items = [[{ id: 'a' }], [{ id: 'b' }]];
    const list = await held(items);
    await list.answer();
    if (first) list.change();
    void list.cache.fetchNext(list.key);
    if (!first) list.change();
    await vi.advanceTimersByTimeAsync(200);
    // `a` was read meanwhile and went behind `b`.
    items.splice(0, 2, [{ id: 'b' }], [{ id: 'a' }]);
    await list.answer();
    expect(list.ids()).toEqual(['a', 'a']);
    await vi.advanceTimersByTimeAsync(CACHE_LIMITS.refetchDebounceMs);
    await list.answer();
    await list.answer();
    expect(list.ids()).toEqual(['b', 'a']);
  });

  it('a list that nobody shows any more is read again when it is shown', async () => {
    const list = await held([[{ id: 'a' }]]);
    list.change();
    list.off();
    await list.answer();
    await vi.advanceTimersByTimeAsync(1_000);
    expect(list.inputs).toHaveLength(1);
    list.cache.subscribe('inbox.list', { filter: 'all' }, noop);
    await vi.advanceTimersByTimeAsync(0);
    expect(list.inputs).toHaveLength(2);
  });
});

describe('query cache (L30 §5.6)', () => {
  it('stops a search that nobody waits for, and asks again when it is typed once more', async () => {
    const signals: (AbortSignal | undefined)[] = [];
    const h = createHarness({
      params: 'latency=50',
      client: (core) =>
        wrapClient(core.client, (path, call) => (input, options) => {
          if (path === 'search.query') signals.push(options?.signal);
          return call(input, options);
        }),
    });
    await vi.advanceTimersByTimeAsync(500);
    const off = h.layer.cache.subscribe('search.query', { q: 'n' }, noop);
    await vi.advanceTimersByTimeAsync(0);
    off();
    expect(signals.map((signal) => signal?.aborted)).toEqual([true]);
    h.layer.cache.subscribe('search.query', { q: 'n' }, noop);
    await vi.advanceTimersByTimeAsync(1_000);
    expect(signals).toHaveLength(2);
    expect(h.layer.cache.entry('search.query', { q: 'n' }).snapshot.status).toBe('ready');
  });

  it('L30 AC 6: two subscribers share one request; a remount within 5 min shows the cache and refetches when stale', async () => {
    const h = createHarness();
    await vi.advanceTimersByTimeAsync(0);
    const offA = h.layer.cache.subscribe('agents.get', { id: nova }, noop);
    const offB = h.layer.cache.subscribe('agents.get', { id: nova }, noop);
    await vi.advanceTimersByTimeAsync(0);
    expect(h.callsTo('agents.get')).toHaveLength(1);
    offA();
    offB();

    // A change while nobody is mounted only marks the entry stale.
    await h.core.client.agents.pause({ id: nova });
    await vi.advanceTimersByTimeAsync(200);
    expect(h.callsTo('agents.get')).toHaveLength(1);

    await vi.advanceTimersByTimeAsync(60_000);
    const offC = h.layer.cache.subscribe('agents.get', { id: nova }, noop);
    const entry = h.layer.cache.entry('agents.get', { id: nova });
    expect(entry.snapshot.status).toBe('ready');
    expect((entry.snapshot.data as { state: string }).state).toBe('active');
    await vi.advanceTimersByTimeAsync(0);
    expect(h.callsTo('agents.get')).toHaveLength(2);
    expect((entry.snapshot.data as { state: string }).state).toBe('paused');
    offC();
  });

  it('a released entry is dropped after 5 min', async () => {
    const h = createHarness();
    await vi.advanceTimersByTimeAsync(0);
    const off = h.layer.cache.subscribe('agents.get', { id: nova }, noop);
    await vi.advanceTimersByTimeAsync(0);
    off();
    await vi.advanceTimersByTimeAsync(CACHE_LIMITS.gcAfterMs);
    h.layer.cache.sweep();
    expect(h.layer.cache.peek(`agents.get\u0000{"id":"${nova}"}`)).toBeUndefined();
  });

  it('L30 AC 7: an agents item refetches mounted agents.list and agents.get of that id once within 100 ms', async () => {
    const h = createHarness();
    await vi.advanceTimersByTimeAsync(0);
    const offs = [
      h.layer.cache.subscribe('agents.list', {}, noop),
      h.layer.cache.subscribe('agents.get', { id: nova }, noop),
      h.layer.cache.subscribe('agents.get', { id: rune }, noop),
    ];
    await vi.advanceTimersByTimeAsync(0);
    const before = {
      list: h.callsTo('agents.list').length,
      nova: h.callsTo('agents.get').filter((c) => (c.input as { id: string }).id === nova).length,
      rune: h.callsTo('agents.get').filter((c) => (c.input as { id: string }).id === rune).length,
    };
    h.layer.applyFeedItem({
      seq: h.layer.feedPosition + 1,
      topic: 'agents',
      entityId: nova,
      op: 'upsert',
    });
    await vi.advanceTimersByTimeAsync(100);
    expect(h.callsTo('agents.list').length - before.list).toBe(1);
    expect(
      h.callsTo('agents.get').filter((c) => (c.input as { id: string }).id === nova).length -
        before.nova,
    ).toBe(1);
    expect(
      h.callsTo('agents.get').filter((c) => (c.input as { id: string }).id === rune).length -
        before.rune,
    ).toBe(0);
    for (const off of offs) off();
  });

  it('L30 AC 7: the same holds end to end through the mock feed', async () => {
    const h = createHarness();
    await vi.advanceTimersByTimeAsync(0);
    const off = h.layer.cache.subscribe('agents.get', { id: nova }, noop);
    const offRune = h.layer.cache.subscribe('agents.get', { id: rune }, noop);
    await vi.advanceTimersByTimeAsync(0);
    const count = (id: string) =>
      h.callsTo('agents.get').filter((c) => (c.input as { id: string }).id === id).length;
    await h.core.client.agents.pause({ id: nova });
    // 50 ms feed coalescing in the mock + 50 ms refetch debounce.
    await vi.advanceTimersByTimeAsync(100);
    expect(count(nova)).toBe(2);
    expect(count(rune)).toBe(1);
    off();
    offRune();
  });

  it('L30 AC 15: a query absent from capabilities is unavailable and issues no request', async () => {
    const h = createHarness({ client: withoutAudit });
    await vi.advanceTimersByTimeAsync(0);
    h.layer.cache.subscribe('audit.list', {}, noop);
    await vi.advanceTimersByTimeAsync(1_000);
    expect(h.layer.cache.entry('audit.list', {}).snapshot.status).toBe('unavailable');
    expect(h.callsTo('audit.list')).toHaveLength(0);
  });

  it('L30 AC 15: on the desktop target too, before and after the hello arrives', async () => {
    const h = createHarness({ target: 'desktop', closed: true, client: withoutAudit });
    h.layer.cache.subscribe('audit.list', {}, noop);
    h.transport.open(h.client, 1);
    await vi.advanceTimersByTimeAsync(0);
    expect(h.layer.cache.entry('audit.list', {}).snapshot.status).toBe('unavailable');
    expect(h.callsTo('audit.list')).toHaveLength(0);
  });

  it('a retryable error retries after 0.5, 1 and 2 s, then fails', async () => {
    const h = createHarness({ params: 'live=off&fail=agents.get' });
    await vi.advanceTimersByTimeAsync(0);
    h.layer.cache.subscribe('agents.get', { id: nova }, noop);
    await vi.advanceTimersByTimeAsync(0);
    expect(h.callsTo('agents.get')).toHaveLength(1);
    await vi.advanceTimersByTimeAsync(500 + 1_000 + 2_000);
    expect(h.callsTo('agents.get')).toHaveLength(4);
    const entry = h.layer.cache.entry('agents.get', { id: nova });
    expect(entry.snapshot.status).toBe('error');
    expect(entry.snapshot.error?.code).toBe('core.unavailable');
  });

  it('a delete item for an entity sets its get entry to ready with no data', async () => {
    const h = createHarness();
    await vi.advanceTimersByTimeAsync(0);
    h.layer.cache.subscribe('conversations.get', { id: fixtureId('cnv', 'dm-nova') }, noop);
    await vi.advanceTimersByTimeAsync(0);
    await h.core.client.conversations.delete({ id: fixtureId('cnv', 'dm-nova') });
    await vi.advanceTimersByTimeAsync(100);
    const entry = h.layer.cache.entry('conversations.get', { id: fixtureId('cnv', 'dm-nova') });
    expect(entry.snapshot.status).toBe('ready');
    expect(entry.snapshot.data).toBeUndefined();
  });
});

it.each(['mcp.getServer', 'integrations.get'] as const)(
  'keeps %s detail until a refetch after a summary command',
  async (path) => {
    const h = createHarness({ params: 'live=off' });
    await vi.advanceTimersByTimeAsync(0);
    const id = path === 'mcp.getServer' ? fixtureId('mcp', 'demo') : 'demo';
    const entry = h.layer.cache.entry(path, { id });
    const full = { id, name: 'first', detail: 'preserve' };
    entry.data = full;
    h.layer.cache.replaceEntity({ id, name: 'second' });
    expect(entry.data).toEqual(full);
  },
);
