import { describe, expect, it } from 'vitest';
import { KodaError } from '../kernel';
import { testKernel } from '../kernel/testing';
import type { JsonValue, KernelMeta } from '../db';
import { FIRST_REFRESH_DELAY_MS, RETRY_DELAY_MS, createRefreshScheduler } from './scheduler';
import { META_FAILURES, utcDay } from './refresh';

const HOUR = 60 * 60_000;

/** Lets the scheduler's awaited refresh settle after a timer fired. */
const settle = async () => {
  for (let i = 0; i < 5; i += 1) await new Promise<void>((resolve) => setImmediate(resolve));
};

function setup(outcomes: boolean[], failedToday = 0) {
  const k = testKernel(Date.UTC(2026, 0, 1, 6));
  const store = new Map<string, JsonValue>();
  if (failedToday > 0) {
    store.set(META_FAILURES, { day: utcDay(k.clock.now()), count: failedToday });
  }
  const meta: KernelMeta = {
    get: (key) => store.get(key),
    set: (_tx, key, value) => void store.set(key, value),
  };
  const calls: number[] = [];
  const scheduler = createRefreshScheduler({
    clock: k.clock,
    logger: k.logger,
    meta,
    settings: {
      refreshHours: () => Promise.resolve(24),
      networkRefresh: () => Promise.resolve(true),
    },
    refresh: () => {
      calls.push(k.clock.now());
      if (outcomes.shift() ?? true) return Promise.resolve();
      // The refresher counts its own failures in kernel_meta (refresh.ts `fail`).
      const day = utcDay(k.clock.now());
      const prev = store.get(META_FAILURES);
      const count =
        typeof prev === 'object' && prev !== null && !Array.isArray(prev)
          ? Number(prev['count'])
          : 0;
      store.set(META_FAILURES, { day, count: count + 1 });
      return Promise.reject(new KodaError('provider.unreachable'));
    },
  });
  return { k, scheduler, calls };
}

async function advance(k: ReturnType<typeof testKernel>, ms: number) {
  k.clock.advance(ms);
  await settle();
}

describe('catalogue refresh schedule (L04 §5.3)', () => {
  it('first refreshes 60 s after start, then every refreshHours', async () => {
    const { k, scheduler, calls } = setup([true, true]);
    scheduler.start();
    await advance(k, FIRST_REFRESH_DELAY_MS - 1);
    expect(calls).toHaveLength(0);
    await advance(k, 1);
    expect(calls).toHaveLength(1);
    await advance(k, 24 * HOUR);
    expect(calls).toHaveLength(2);
    scheduler.stop();
  });

  it('retries a failure after 1 h, at most 3 failed tries per UTC day', async () => {
    const { k, scheduler, calls } = setup([false, false, false, true]);
    scheduler.start();
    await advance(k, FIRST_REFRESH_DELAY_MS);
    await advance(k, RETRY_DELAY_MS);
    await advance(k, RETRY_DELAY_MS);
    expect(calls).toHaveLength(3);
    // Third failure today: no retry in an hour; the next try waits for the regular interval.
    await advance(k, RETRY_DELAY_MS);
    expect(calls).toHaveLength(3);
    await advance(k, 24 * HOUR);
    expect(calls).toHaveLength(4);
    scheduler.stop();
  });

  it('keeps the 3-failures-per-UTC-day cap across a restart', async () => {
    // A Core restarted after today's third failure: no try at boot + 60 s.
    const { k, scheduler, calls } = setup([true], 3);
    scheduler.start();
    await advance(k, FIRST_REFRESH_DELAY_MS);
    await advance(k, RETRY_DELAY_MS);
    expect(calls).toHaveLength(0);
    // The regular interval (24 h) is later than the next UTC day (18 h away): it waits for it.
    await advance(k, 24 * HOUR - RETRY_DELAY_MS);
    expect(calls).toHaveLength(1);
    scheduler.stop();
  });

  it('stops firing once stopped', async () => {
    const { k, scheduler, calls } = setup([]);
    scheduler.start();
    scheduler.stop();
    await advance(k, 48 * HOUR);
    expect(calls).toHaveLength(0);
    expect(k.clock.pendingTimers()).toBe(0);
  });
});
