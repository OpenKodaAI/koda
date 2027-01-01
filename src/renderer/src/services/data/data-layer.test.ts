import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { KodaError } from '@koda/contracts/errors';
import { createMockCore, fixtureId, type MockCore } from '../mock-core';
import { rendererMeta, type ProcedurePath } from '../procedures';
import { CONNECT_TIMEOUT_MS, DataLayer } from './data-layer';
import { createLoopbackTransport } from '../transport/loopback';
import { queryKey } from './keys';
import { createHarness, delayReplies, testId, wrapClient, type Harness } from './test-harness';

const nova = fixtureId('agt', 'nova');

beforeEach(() => {
  vi.useFakeTimers();
});

afterEach(() => {
  vi.useRealTimers();
});

describe('boot (L30 §5.8)', () => {
  it('boots from system.boot, seeds the cache and mounts seeded keys without a call', async () => {
    const h = createHarness();
    await vi.advanceTimersByTimeAsync(0);
    expect(h.layer.connection.current.state).toBe('ready');
    expect(h.callsTo('system.boot')).toHaveLength(1);
    const entry = h.layer.cache.entry('agents.list', {});
    expect(entry.snapshot.status).toBe('ready');
    h.layer.cache.subscribe('agents.list', {}, () => {});
    await vi.advanceTimersByTimeAsync(0);
    expect(h.callsTo('agents.list')).toHaveLength(0);
    expect(h.callsTo('feed.changes')).toHaveLength(1);
  });

  it('L30 AC 1: a desktop window without a port stays reconnecting and calls nothing', async () => {
    const h = createHarness({ closed: true });
    void h.layer.cache.prefetch('agents.get', { id: nova });
    await vi.advanceTimersByTimeAsync(CONNECT_TIMEOUT_MS + 1);
    expect(h.layer.connection.current.state).toBe('reconnecting');
    expect(h.calls).toHaveLength(0);
  });
});

describe('reconnect and resync (L30 §5.5)', () => {
  const agentIds = ['nova', 'rune', 'echo', 'juno', 'pixel', 'sage', 'bolt'].map((slug) =>
    fixtureId('agt', slug),
  );

  function mountAll(h: Harness): void {
    for (const id of agentIds) h.layer.cache.subscribe('agents.get', { id }, () => {});
    h.layer.cache.subscribe('agents.list', {}, () => {});
    h.layer.cache.subscribe('conversations.list', {}, () => {});
    h.layer.cache.subscribe('settings.all', {}, () => {});
    h.layer.cache.subscribe('profile.get', {}, () => {});
  }

  /** Counts concurrent calls of query paths and delays their replies by 100 ms. */
  function concurrency(core: MockCore, stats: { now: number; max: number }) {
    return wrapClient(core.client, (path, call) =>
      rendererMeta(path).kind === 'query'
        ? async (input, options) => {
            stats.now += 1;
            stats.max = Math.max(stats.max, stats.now);
            try {
              const output = await call(input, options);
              await new Promise((resolve) => setTimeout(resolve, 100));
              return output;
            } finally {
              stats.now -= 1;
            }
          }
        : call,
    );
  }

  it('L30 AC 12: a reply already queued for delivery cannot restore a grant from a dead client', async () => {
    const core = createMockCore({ params: new URLSearchParams('live=off') });
    const port = createLoopbackTransport();
    let grants = 0;
    // Hold the reply above the link, after the transport would have stopped racing a close.
    const client = wrapClient(core.client, (path, call) =>
      path !== 'artifacts.frameUrl'
        ? call
        : async () => {
            const grant = ++grants;
            if (grant === 1) await new Promise((resolve) => setTimeout(resolve, 1_000));
            return { url: 'koda-artifact://' + String(grant).repeat(32) + '/file.html' };
          },
    );
    const layer = new DataLayer({
      transport: { ...port, client },
      target: 'desktop',
      newId: testId,
    });
    layer.start();
    port.open(core.client, 1);
    await vi.advanceTimersByTimeAsync(0);
    const input = { id: fixtureId('art', 'example'), version: 1 };
    const key = queryKey('artifacts.frameUrl', input);
    const release = layer.cache.subscribe('artifacts.frameUrl', input, () => {});
    await vi.advanceTimersByTimeAsync(1);
    expect(grants).toBe(1);
    port.close();
    port.open(core.client, 2);
    await vi.advanceTimersByTimeAsync(100);
    expect(grants).toBe(2);
    const fresh = layer.cache.peek(key)?.snapshot;
    expect(fresh?.status).toBe('ready');
    await vi.advanceTimersByTimeAsync(1_000);
    expect(layer.cache.peek(key)?.snapshot).toBe(fresh);
    release();
    layer.dispose();
  });

  it('L30 AC 12: after a Core restart with the feed position held, only entries with matching items refetch', async () => {
    const h = createHarness();
    await vi.advanceTimersByTimeAsync(0);
    mountAll(h);
    await vi.advanceTimersByTimeAsync(500);
    const before = h.calls.length;
    h.transport.close();
    await h.core.client.agents.pause({ id: nova });
    h.transport.open(h.client, 2);
    await vi.advanceTimersByTimeAsync(500);
    const queries = h.calls
      .slice(before)
      .filter((call) => rendererMeta(call.path as ProcedurePath).kind === 'query')
      .filter((call) => call.path !== 'system.hello')
      .map((call) => `${call.path} ${JSON.stringify(call.input)}`);
    expect(queries.sort()).toEqual(['agents.list {}', `agents.get {"id":"${nova}"}`].sort());
  });

  it('L30 AC 12: with the feed position pruned, every mounted query refetches with at most 6 in flight', async () => {
    const stats = { now: 0, max: 0 };
    const h = createHarness({ client: (core) => concurrency(core, stats) });
    await vi.advanceTimersByTimeAsync(0);
    mountAll(h);
    await vi.advanceTimersByTimeAsync(1_000);
    h.transport.close();
    await h.core.client.agents.pause({ id: nova });
    h.core.kernel.prune(h.core.kernel.head);
    stats.max = 0;
    const before = h.calls.length;
    h.transport.open(h.client, 2);
    await vi.advanceTimersByTimeAsync(2_000);
    const refetched = new Set(
      h.calls
        .slice(before)
        .filter((call) => call.path !== 'system.hello' && call.path !== 'feed.changes')
        .filter((call) => rendererMeta(call.path as ProcedurePath).kind === 'query')
        .map((call) => `${call.path} ${JSON.stringify(call.input)}`),
    );
    expect(refetched.size).toBe(agentIds.length + 4);
    expect(stats.max).toBeLessThanOrEqual(6);
    expect(stats.max).toBeGreaterThan(1);
  });

  it('L30 AC 13: a hello with another instanceId clears the cache, drops pending commands and reloads to #/', async () => {
    const h = createHarness({
      client: (core) => delayReplies(core.client, ['agents.pause'], 1_000),
    });
    await vi.advanceTimersByTimeAsync(0);
    h.layer.cache.subscribe('agents.get', { id: nova }, () => {});
    await vi.advanceTimersByTimeAsync(0);
    const pending = h.layer
      .runCommand('agents.pause', { id: nova })
      .catch((error: unknown) => error);
    await vi.advanceTimersByTimeAsync(10);
    h.transport.close();
    const other = createMockCore({ params: new URLSearchParams('live=off'), instance: 2 });
    h.transport.open(other.client, 2);
    await vi.advanceTimersByTimeAsync(2_000);
    expect(h.reloads).toBe(1);
    expect(h.layer.cache.size).toBe(0);
    expect(((await pending) as KodaError).code).toBe('core.unavailable');
    expect(h.callsTo('agents.pause')).toHaveLength(1);
  });

  it('L30 AC 13: the same instanceId with another dataEpoch also reloads', async () => {
    const h = createHarness();
    await vi.advanceTimersByTimeAsync(0);
    h.transport.close();
    h.core.identity.dataEpoch = 'epoch-imported';
    h.transport.open(h.client, 2);
    await vi.advanceTimersByTimeAsync(100);
    expect(h.reloads).toBe(1);
  });

  it('L30 AC 36: a restore or import changes dataEpoch, not instanceId; a wipe changes both; each reloads', async () => {
    for (const change of ['dataEpoch', 'instanceId'] as const) {
      const h = createHarness();
      await vi.advanceTimersByTimeAsync(0);
      h.transport.close();
      h.core.identity[change] = `${change}-2`;
      h.transport.open(h.client, 2);
      await vi.advanceTimersByTimeAsync(100);
      expect(h.reloads).toBe(1);
    }
  });

  it('a hello with the same identity keeps the cache and does not reload', async () => {
    const h = createHarness();
    await vi.advanceTimersByTimeAsync(0);
    h.layer.cache.subscribe('agents.get', { id: nova }, () => {});
    await vi.advanceTimersByTimeAsync(0);
    h.transport.close();
    expect(h.layer.connection.current.state).toBe('reconnecting');
    h.transport.open(h.client, 2);
    await vi.advanceTimersByTimeAsync(100);
    expect(h.reloads).toBe(0);
    expect(h.layer.connection.current.state).toBe('ready');
    expect(h.layer.cache.entry('agents.get', { id: nova }).snapshot.status).toBe('ready');
  });
});

describe('the window state a status.watch stream opens with (adv-m3 #20)', () => {
  it('is the real visibility and focus, only for status.watch', async () => {
    const { windowStateOf } = await import('./window-state');
    const hidden = vi.spyOn(document, 'hidden', 'get').mockReturnValue(true);
    const focus = vi.spyOn(document, 'hasFocus').mockReturnValue(false);
    expect(windowStateOf('status.watch', { clientId: 'w', visible: true, focused: true })).toEqual({
      clientId: 'w',
      visible: false,
      focused: false,
    });
    expect(windowStateOf('agents.live', { a: 1 })).toEqual({ a: 1 });
    hidden.mockRestore();
    focus.mockRestore();
  });

  // The two tests above the data layer pass with the helper alone; these two fail when the stream
  // registry is not given the hook (`refreshInput`), which is what the Core actually receives.
  it('a stream opened while the window is hidden and unfocused tells the Core so', async () => {
    const hidden = vi.spyOn(document, 'hidden', 'get').mockReturnValue(true);
    const focus = vi.spyOn(document, 'hasFocus').mockReturnValue(false);
    const h = createHarness();
    await vi.advanceTimersByTimeAsync(0);
    h.layer.subscribeStream(
      'status.watch',
      { clientId: 'w', visible: true, focused: true },
      () => {},
    );
    await vi.advanceTimersByTimeAsync(100);
    const [call] = h.callsTo('status.watch');
    expect(call?.input).toMatchObject({ clientId: 'w', visible: false, focused: false });
    hidden.mockRestore();
    focus.mockRestore();
  });

  it('a re-opened stream sends the state of the window now, not the one it was subscribed with', async () => {
    const hidden = vi.spyOn(document, 'hidden', 'get').mockReturnValue(false);
    const focus = vi.spyOn(document, 'hasFocus').mockReturnValue(true);
    const h = createHarness();
    await vi.advanceTimersByTimeAsync(0);
    h.layer.subscribeStream(
      'status.watch',
      { clientId: 'w', visible: true, focused: true },
      () => {},
    );
    await vi.advanceTimersByTimeAsync(100);
    expect(h.callsTo('status.watch')[0]?.input).toMatchObject({ visible: true, focused: true });
    // The window is hidden while the link is down; the stream re-opens on reconnect.
    hidden.mockReturnValue(true);
    focus.mockReturnValue(false);
    h.transport.close();
    await vi.advanceTimersByTimeAsync(100);
    h.transport.open(h.client, 2);
    await vi.advanceTimersByTimeAsync(1_000);
    const calls = h.callsTo('status.watch');
    expect(calls.length).toBeGreaterThan(1);
    expect(calls.at(-1)?.input).toMatchObject({ visible: false, focused: false });
    hidden.mockRestore();
    focus.mockRestore();
  });
});
