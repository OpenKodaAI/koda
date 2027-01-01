import { afterEach, describe, expect, it } from 'vitest';
import { nextLocalDayAt } from './buckets';
import { flatRule, usageEvent, usageHarness, type UsageHarness } from './testing';
import { createToday } from './today';

/** `usage.today` (L21 §5.9.9): the null-money rule and the local day boundary (adv-m3 #15, #9, #10). */

let h: UsageHarness;
afterEach(() => h.close());

const PRICED = 'prv_01JT0000000000000000000PA1:model-a';
const UNPRICED = 'prv_01JT0000000000000000000PA1:model-b';
const NOON = Date.UTC(2026, 0, 1, 12);

function todayOf(timezone = 'UTC') {
  return createToday({ db: h.db, clock: h.clock, timezone: () => timezone });
}

describe('usage.today', () => {
  it('one priced and one unpriced call: the priced sum with the unpriced counted, never null', () => {
    h = usageHarness({ start: NOON, timezone: 'UTC' });
    h.prices.add(PRICED, flatRule(1_000_000, 1_000_000));
    h.ledger.record(usageEvent({ at: NOON - 1_000, startedAt: NOON - 2_000 }));
    h.ledger.record(
      usageEvent({ at: NOON - 1_000, startedAt: NOON - 2_000, modelId: UNPRICED, modelSlug: 'b' }),
    );
    const day = todayOf().today();
    expect(day.billedMicro).toBe(1_500);
    expect(day.unpricedRequests).toBe(1);
    expect(day.requests).toBe(2);
    expect(day.equivalentMicro).toBe(0);
  });

  it('only unpriced calls: billed is null (unknown), not 0', () => {
    h = usageHarness({ start: NOON, timezone: 'UTC' });
    h.ledger.record(usageEvent({ at: NOON - 1_000, modelId: UNPRICED, modelSlug: 'b' }));
    expect(todayOf().today()).toMatchObject({ billedMicro: null, unpricedRequests: 1 });
  });

  it('R4400: tokens written to a cache are input, and only tokens read from one are cached', () => {
    h = usageHarness({ start: NOON, timezone: 'UTC' });
    const usage = {
      inputTokens: 100,
      cacheReadTokens: 30,
      cacheWrite5mTokens: 5,
      cacheWrite1hTokens: 2,
      outputTokens: 10,
    };
    h.ledger.record(usageEvent({ at: NOON - 1_000, usage }));
    expect(todayOf().today()).toMatchObject({
      inputTokens: 107,
      cachedTokens: 30,
      outputTokens: 10,
      tokens: 147,
    });
  });

  it('an estimated call is counted in estimatedRequests', () => {
    h = usageHarness({
      start: NOON,
      timezone: 'UTC',
      estimator: { estimate: () => ({ inputTokens: 100 }) },
    });
    h.prices.add(PRICED, flatRule(1_000_000, 1_000_000));
    h.ledger.record(usageEvent({ at: NOON - 1_000, usage: null, status: 'aborted' }));
    expect(todayOf().today()).toMatchObject({ estimatedRequests: 1, tokens: 100 });
  });

  it('the day is the local day of the workspace zone: yesterday`s 23:59 is not today', () => {
    // 2026-01-01 12:00 UTC is 09:00 in São Paulo (UTC−3).
    h = usageHarness({ start: NOON, timezone: 'America/Sao_Paulo' });
    h.prices.add(PRICED, flatRule(1_000_000, 1_000_000));
    // 02:30 UTC on Jan 1 is 23:30 on Dec 31 in São Paulo.
    h.ledger.record(
      usageEvent({ at: Date.UTC(2026, 0, 1, 2, 30), startedAt: Date.UTC(2026, 0, 1, 2, 29) }),
    );
    h.ledger.record(
      usageEvent({ at: Date.UTC(2026, 0, 1, 3, 30), startedAt: Date.UTC(2026, 0, 1, 3, 29) }),
    );
    const zoned = todayOf('America/Sao_Paulo');
    expect(zoned.today().requests).toBe(1);
    expect(zoned.dayEndsAt?.()).toBe(Date.UTC(2026, 0, 2, 3));
  });
});

describe('nextLocalDayAt', () => {
  it('finds the next local midnight, also across a DST change', () => {
    expect(nextLocalDayAt(Date.UTC(2026, 0, 1, 12), 'UTC')).toBe(Date.UTC(2026, 0, 2));
    // New York springs forward on 2026-03-08 (a 23-hour day) and falls back on 2026-11-01 (25 h).
    expect(nextLocalDayAt(Date.UTC(2026, 2, 8, 6), 'America/New_York')).toBe(
      Date.UTC(2026, 2, 9, 4),
    );
    expect(nextLocalDayAt(Date.UTC(2026, 10, 1, 5), 'America/New_York')).toBe(
      Date.UTC(2026, 10, 2, 5),
    );
  });
});
