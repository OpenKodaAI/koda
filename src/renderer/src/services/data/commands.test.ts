import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { KodaError } from '@koda/contracts/errors';
import { fixtureId } from '../mock-core';
import { COMMAND_LIMITS } from './commands';
import { createHarness, delayReplies, wrapClient, type Harness } from './test-harness';

const nova = fixtureId('agt', 'nova');
const noop = () => {};

beforeEach(() => {
  vi.useFakeTimers();
});

afterEach(() => {
  vi.useRealTimers();
});

const agentChanges = (h: Harness, id: string) =>
  h.core.kernel.changesAfter(0).filter((item) => item.topic === 'agents' && item.entityId === id);

const keysOf = (h: Harness, path: string) =>
  h.callsTo(path).map((call) => (call.input as { idempotencyKey?: string }).idempotencyKey);

const statesOf = (h: Harness, path: string) =>
  h.states.filter(([p]) => p === path).map(([, state]) => state);

async function settle<T>(promise: Promise<T>): Promise<{ value?: T; error?: KodaError }> {
  return promise.then(
    (value) => ({ value }),
    (error: unknown) => ({ error: error as KodaError }),
  );
}

describe('runCommand (L30 §4.2, §5.4)', () => {
  it('L30 AC 8: feed items up to the command changeSeq are ignored for that entity; the next one refetches', async () => {
    const h = createHarness();
    await vi.advanceTimersByTimeAsync(0);
    for (let i = 0; i < 9; i += 1) {
      await h.core.client.settings.set({ key: 'fontSize', value: 13 + (i % 2) });
    }
    h.layer.cache.subscribe('agents.get', { id: nova }, noop);
    await vi.advanceTimersByTimeAsync(100);
    const gets = () => h.callsTo('agents.get').length;
    const before = gets();
    await h.layer.runCommand('agents.pause', { id: nova });
    expect(h.layer.appliedSeq.get(`agents/${nova}`)).toBe(10);
    await vi.advanceTimersByTimeAsync(200);
    expect(gets()).toBe(before);
    h.layer.applyFeedItem({ seq: 10, topic: 'agents', entityId: nova, op: 'upsert' });
    await vi.advanceTimersByTimeAsync(100);
    expect(gets()).toBe(before);

    await h.core.client.agents.resume({ id: nova });
    expect(h.core.kernel.head).toBe(11);
    await vi.advanceTimersByTimeAsync(100);
    expect(gets()).toBe(before + 1);
  });

  it('L30 AC 9: a failing command restores the exact previous value and shows one toast', async () => {
    const h = createHarness({ params: 'live=off&latency=100' });
    await vi.advanceTimersByTimeAsync(300);
    h.layer.cache.subscribe('agents.get', { id: nova }, noop);
    await vi.advanceTimersByTimeAsync(300);
    const entry = h.layer.cache.entry('agents.get', { id: nova });
    const previous = entry.snapshot.data;
    const run = h.layer.runCommand(
      'agents.resume',
      { id: nova },
      {
        optimistic: (_cache, input) => [
          {
            path: 'agents.get',
            input: { id: input.id },
            update: (agent) => ({ ...(agent as object), state: 'active', name: 'Optimistic' }),
          },
        ],
      },
    );
    const outcome = settle(run);
    await vi.advanceTimersByTimeAsync(0);
    expect((entry.data as { name: string }).name).toBe('Optimistic');
    await vi.advanceTimersByTimeAsync(200);
    const { error } = await outcome;
    expect(error?.code).toBe('agent.invalid_transition');
    expect(entry.data).toBe(previous);
    expect(h.toasts).toEqual([{ key: 'agent.invalid_transition' }]);
  });

  it('L23 §5.4: "no" to a question of the system shows no words where the caller needs none', async () => {
    const h = createHarness();
    const set = vi.spyOn(h.core.client.settings, 'set');
    set.mockRejectedValue(new KodaError('rpc.cancelled'));
    const input = { key: 'computer.desktop.uinputOptIn', value: true } as const;
    await expect(
      h.layer.runCommand('settings.set', input, { cancelNotice: false }),
    ).rejects.toMatchObject({ code: 'rpc.cancelled' });
    expect(h.toasts).toEqual([]);
    await expect(h.layer.runCommand('settings.set', input)).rejects.toThrow();
    expect(h.toasts).toEqual([{ key: 'rpc.cancelled' }]);
  });

  it('L30 AC 9: a validation error is returned to the caller with no toast', async () => {
    const h = createHarness();
    await vi.advanceTimersByTimeAsync(0);
    const { error } = await settle(
      h.layer.runCommand('conversations.update', { id: fixtureId('cnv', 'dm-nova') }),
    );
    expect(error?.code).toBe('rpc.invalid_input');
    expect(h.toasts).toEqual([]);
  });

  it('a stale rev is a conflict: the entity is refetched and the "changed elsewhere" notice shows', async () => {
    const h = createHarness();
    await vi.advanceTimersByTimeAsync(0);
    h.layer.cache.subscribe('agents.get', { id: nova }, noop);
    await vi.advanceTimersByTimeAsync(0);
    const before = h.callsTo('agents.get').length;
    const { error } = await settle(
      h.layer.runCommand('agents.update', { id: nova, rev: 99, patch: { description: 'x' } }),
    );
    expect(error?.code).toBe('db.conflict');
    await vi.advanceTimersByTimeAsync(100);
    expect(h.notices).toEqual([{ key: 'common.changed_elsewhere' }]);
    expect(h.toasts).toEqual([]);
    expect(h.callsTo('agents.get').length).toBe(before + 1);
  });

  it('a conflict the caller shows itself (conflictNotice: false) refetches without the notice', async () => {
    const h = createHarness();
    await vi.advanceTimersByTimeAsync(0);
    h.layer.cache.subscribe('agents.get', { id: nova }, noop);
    await vi.advanceTimersByTimeAsync(0);
    const before = h.callsTo('agents.get').length;
    const { error } = await settle(
      h.layer.runCommand(
        'agents.update',
        { id: nova, rev: 99, patch: { description: 'x' } },
        { conflictNotice: false },
      ),
    );
    expect(error?.code).toBe('db.conflict');
    await vi.advanceTimersByTimeAsync(100);
    expect(h.notices).toEqual([]);
    expect(h.toasts).toEqual([]);
    expect(h.callsTo('agents.get').length).toBe(before + 1);
  });

  it('L30 AC 10: a command whose port closes after sending is resent once after hello, with the same key, and applied once', async () => {
    const h = createHarness({
      client: (core) => delayReplies(core.client, ['agents.pause'], 1_000),
    });
    await vi.advanceTimersByTimeAsync(0);
    const run = settle(h.layer.runCommand('agents.pause', { id: nova }));
    await vi.advanceTimersByTimeAsync(10);
    expect(agentChanges(h, nova)).toHaveLength(1);
    h.transport.close();
    await vi.advanceTimersByTimeAsync(8_000);
    expect(statesOf(h, 'agents.pause')).toContain('unconfirmed');
    h.transport.open(h.client, 2);
    await vi.advanceTimersByTimeAsync(2_000);
    const { value, error } = await run;
    expect(error).toBeUndefined();
    expect((value as { state: string }).state).toBe('paused');
    expect(statesOf(h, 'agents.pause').at(-1)).toBe('confirmed');
    const keys = keysOf(h, 'agents.pause');
    expect(keys).toHaveLength(2);
    expect(keys[0]).toBeDefined();
    expect(keys[1]).toBe(keys[0]);
    expect(agentChanges(h, nova)).toHaveLength(1);
    expect(h.toasts).toEqual([]);
  });

  it('L30 AC 10: a command never sent while the port is closed goes out once it reopens', async () => {
    const h = createHarness();
    await vi.advanceTimersByTimeAsync(0);
    h.transport.close();
    const run = settle(h.layer.runCommand('agents.pause', { id: nova }));
    await vi.advanceTimersByTimeAsync(1_000);
    h.transport.open(h.client, 2);
    await vi.advanceTimersByTimeAsync(100);
    expect((await run).error).toBeUndefined();
    expect(h.callsTo('agents.pause')).toHaveLength(1);
  });

  it('L30 AC 10: after a Core restart that committed the command, the resend gets the stored result', async () => {
    const h = createHarness({
      client: (core) => delayReplies(core.client, ['agents.pause'], 1_000),
    });
    await vi.advanceTimersByTimeAsync(0);
    const run = settle(h.layer.runCommand('agents.pause', { id: nova }));
    await vi.advanceTimersByTimeAsync(10);
    // The Core committed, then restarted (new coreEpoch, same instance and data epoch).
    h.transport.close();
    await vi.advanceTimersByTimeAsync(3_000);
    h.transport.open(h.client, 7);
    await vi.advanceTimersByTimeAsync(2_000);
    expect((await run).error).toBeUndefined();
    expect(agentChanges(h, nova)).toHaveLength(1);
    expect(h.callsTo('agents.pause')).toHaveLength(2);
    expect(h.layer.connection.current.coreEpoch).toBe(7);
  });

  it('a command never sent within 5 s of offline rolls back with the offline toast', async () => {
    const h = createHarness({ closed: true });
    const run = settle(h.layer.runCommand('agents.pause', { id: nova }));
    await vi.advanceTimersByTimeAsync(COMMAND_LIMITS.offlineWindowMs + 1);
    expect((await run).error?.code).toBe('core.unavailable');
    expect(h.toasts).toEqual([{ key: 'common.offline_action_failed' }]);
    expect(h.calls).toHaveLength(0);
  });

  it('L30 AC 11: two commands on one entity run in call order, the second after the first settles', async () => {
    const h = createHarness({
      client: (core) => delayReplies(core.client, ['agents.pause', 'agents.resume'], 300),
    });
    await vi.advanceTimersByTimeAsync(0);
    const first = settle(h.layer.runCommand('agents.pause', { id: nova }));
    const second = settle(h.layer.runCommand('agents.resume', { id: nova }));
    await vi.advanceTimersByTimeAsync(100);
    expect(h.callsTo('agents.resume')).toHaveLength(0);
    await vi.advanceTimersByTimeAsync(1_000);
    expect((await first).error).toBeUndefined();
    expect((await second).error).toBeUndefined();
    const [pause] = h.callsTo('agents.pause');
    const [resume] = h.callsTo('agents.resume');
    expect(resume?.at).toBeGreaterThanOrEqual((pause?.at ?? 0) + 300);
  });

  it('an immediate command (the page is leaving) is posted in the same task, ahead of the queue', async () => {
    const h = createHarness({
      client: (core) => delayReplies(core.client, ['agents.pause', 'agents.resume'], 300),
    });
    await vi.advanceTimersByTimeAsync(0);
    void h.layer.runCommand('agents.pause', { id: nova });
    await vi.advanceTimersByTimeAsync(10);
    // `agents.pause` is still on its way; a queued command would wait for it.
    void h.layer.runCommand('agents.resume', { id: nova }, { immediate: true });
    expect(h.callsTo('agents.resume')).toHaveLength(1);
    await vi.advanceTimersByTimeAsync(1_000);
  });

  it('a queued command is not posted in the same task (the contrast of the immediate one)', async () => {
    const h = createHarness();
    await vi.advanceTimersByTimeAsync(0);
    void h.layer.runCommand('agents.pause', { id: nova });
    expect(h.callsTo('agents.pause')).toHaveLength(0);
    await vi.advanceTimersByTimeAsync(10);
  });

  it('commands on different entities run concurrently', async () => {
    const h = createHarness({ client: (core) => delayReplies(core.client, ['agents.pause'], 300) });
    await vi.advanceTimersByTimeAsync(0);
    void h.layer.runCommand('agents.pause', { id: nova });
    void h.layer.runCommand('agents.pause', { id: fixtureId('agt', 'rune') });
    await vi.advanceTimersByTimeAsync(10);
    expect(h.callsTo('agents.pause')).toHaveLength(2);
  });

  it('L30 AC 37: the 33rd command queued on one entity rejects locally with rpc.rate_limited', async () => {
    const h = createHarness({ closed: true });
    const queued = Array.from({ length: COMMAND_LIMITS.maxQueuedPerEntity }, () =>
      settle(h.layer.runCommand('agents.pause', { id: nova })),
    );
    const { error } = await settle(h.layer.runCommand('agents.pause', { id: nova }));
    expect(error?.code).toBe('rpc.rate_limited');
    expect(error?.retryable).toBe(true);
    expect(h.calls).toHaveLength(0);
    await vi.advanceTimersByTimeAsync(COMMAND_LIMITS.offlineWindowMs * 40);
    await Promise.all(queued);
  });

  it('L03 R14, R5676: a paired device sends no secret, not even to be refused', async () => {
    const h = createHarness({ target: 'pwa' });
    await vi.advanceTimersByTimeAsync(0);
    const { error } = await settle(
      h.layer.runCommand('secrets.submitRequested', {
        requestId: `sfm_${'0'.repeat(26)}`,
        value: 'not-a-real-secret',
      }),
    );
    expect(error?.code).toBe('rpc.forbidden');
    expect(h.callsTo('secrets.submitRequested')).toEqual([]);
    expect(h.toasts).toEqual([{ key: 'common.local_only' }]);
  });

  it('L30 AC 35: sensitive commands carry no key and are never resent; the entry rolls back, refetches and one toast shows', async () => {
    let releaseUnlock = () => {};
    const h = createHarness({
      client: (core) =>
        wrapClient(delayReplies(core.client, ['agents.pause'], 1_000), (path, call) =>
          path === 'vault.unlock' || path === 'secrets.set'
            ? (input) => {
                h.calls.push({ path, input, at: Date.now() });
                return new Promise((resolve) => {
                  releaseUnlock = () => resolve({ value: { ok: true }, changeSeq: 0 });
                });
              }
            : call,
        ),
    });
    await vi.advanceTimersByTimeAsync(0);
    h.layer.cache.subscribe('vault.status', {}, noop);
    await vi.advanceTimersByTimeAsync(0);
    const vaultEntry = h.layer.cache.entry('vault.status', {});
    const previous = vaultEntry.snapshot.data;
    const statusCalls = h.callsTo('vault.status').length;

    const unlock = settle(
      h.layer.runCommand(
        'vault.unlock',
        { passphrase: 'correct horse', idempotencyKey: '01JM0CK0000000000000000001' } as never,
        {
          optimistic: () => [
            {
              path: 'vault.status',
              input: {},
              update: (v) => ({ ...(v as object), state: 'unlocked' }),
            },
          ],
        },
      ),
    );
    const secret = settle(
      h.layer.runCommand('secrets.set', { name: 'TOKEN', value: 's' } as never),
    );
    const pause = settle(h.layer.runCommand('agents.pause', { id: nova }));
    await vi.advanceTimersByTimeAsync(10);
    h.transport.close();
    releaseUnlock();
    await vi.advanceTimersByTimeAsync(500);
    h.transport.open(h.client, 2);
    await vi.advanceTimersByTimeAsync(2_000);

    expect((await unlock).error?.code).toBe('core.unavailable');
    expect((await secret).error?.code).toBe('core.unavailable');
    expect((await pause).error).toBeUndefined();
    for (const path of ['vault.unlock', 'secrets.set']) {
      expect(h.callsTo(path)).toHaveLength(1);
      expect(keysOf(h, path)).toEqual([undefined]);
    }
    expect(h.callsTo('agents.pause')).toHaveLength(2);
    expect(vaultEntry.data).toEqual(previous);
    expect(h.callsTo('vault.status').length).toBeGreaterThan(statusCalls);
    expect(h.toasts).toEqual([
      { key: 'common.offline_action_failed' },
      { key: 'common.offline_action_failed' },
    ]);
  });

  it('L30 AC 36: an unconfirmed command followed by a hello with another dataEpoch rolls back without a toast and reloads', async () => {
    const h = createHarness({
      client: (core) => delayReplies(core.client, ['agents.pause'], 1_000),
    });
    await vi.advanceTimersByTimeAsync(0);
    const run = settle(h.layer.runCommand('agents.pause', { id: nova }));
    await vi.advanceTimersByTimeAsync(10);
    h.transport.close();
    h.core.identity.dataEpoch = 'epoch-restored';
    h.transport.open(h.client, 2);
    await vi.advanceTimersByTimeAsync(2_000);
    expect((await run).error?.code).toBe('core.unavailable');
    expect(statesOf(h, 'agents.pause').at(-1)).toBe('rolled-back');
    expect(h.callsTo('agents.pause')).toHaveLength(1);
    expect(h.toasts).toEqual([]);
    expect(h.reloads).toBe(1);
  });
});
