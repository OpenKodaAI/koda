import { afterEach, describe, expect, it } from 'vitest';
import { createSpend } from './spend';
import { createToday } from './today';
import { flatRule, usageEvent, usageHarness, type UsageHarness } from './testing';

/** `spend` (L21 §5.4, AC 11) and `TodayUsage` (§5.9.9); money is exact micro-USD. */

let h: UsageHarness;
afterEach(() => h.close());

const AGENT = 'agt_01JT000000000000000000AG01' as const;
const OTHER = 'agt_01JT000000000000000000AG02' as const;
const PRICED = 'prv_01JT0000000000000000000PA1:priced';
const UNPRICED = 'prv_01JT0000000000000000000PA1:unpriced';
const at = (day: number, hour = 10) => Date.UTC(2026, 0, day, hour);

function priced(
  over: Parameters<typeof usageEvent>[0] = {},
  attribution: { agentId?: `agt_${string}`; runId?: string; rootRunId?: string } = {},
) {
  return usageEvent({
    modelId: PRICED,
    modelSlug: 'priced',
    modelLabel: 'Priced',
    attribution,
    ...over,
  });
}

describe('spend', () => {
  it('L21 AC 11: run scope sums the root run tree from the raw rows; money matches the rule', () => {
    h = usageHarness();
    h.prices.add(PRICED, flatRule(3_000_000, 15_000_000));
    // 1000 in + 500 out = 3_000 + 7_500 micro.
    h.ledger.record(priced({}, { runId: 'run_a', rootRunId: 'run_a', agentId: AGENT }));
    h.ledger.record(priced({}, { runId: 'run_b', rootRunId: 'run_a', agentId: AGENT }));
    h.ledger.record(priced({}, { runId: 'run_c', rootRunId: 'run_c', agentId: AGENT }));
    const spend = createSpend({ db: h.db });
    expect(spend.spend({ scope: 'run', rootRunId: 'run_a' })).toEqual({
      billedMicro: 21_000,
      equivalentMicro: 0,
      unpricedRequests: 0,
      tokens: 0,
      estimatedRequests: 0,
    });
  });

  it('L21 AC 11: agent-day and workspace-month read usage_hourly and equal the raw sums', () => {
    h = usageHarness();
    h.prices.add(PRICED, flatRule(3_000_000, 15_000_000));
    for (const [day, agentId] of [
      [1, AGENT],
      [1, AGENT],
      [1, OTHER],
      [2, AGENT],
    ] as const) {
      h.ledger.record(priced({ startedAt: at(day), at: at(day) + 5 }, { agentId }));
    }
    const spend = createSpend({ db: h.db });
    const raw = (where: string) =>
      h.db.conn
        .prepare(`select sum(billed_micro) from usage_events where ${where}`)
        .pluck()
        .get() as number;
    const day = spend.spend({ scope: 'agent-day', agentId: AGENT, day: '2026-01-01' });
    expect(day.billedMicro).toBe(raw(`agent_id = '${AGENT}' and local_bucket like '2026-01-01T%'`));
    expect(day.billedMicro).toBe(21_000);
    const month = spend.spend({ scope: 'workspace-month', month: '2026-01' });
    expect(month.billedMicro).toBe(raw("local_bucket like '2026-01-%'"));
    expect(month.billedMicro).toBe(42_000);
    expect(spend.spend({ scope: 'workspace-month', month: '2026-02' }).billedMicro).toBe(0);
  });

  it('L21 §5.4: unpriced rows and estimated rows are counted and their tokens reported', () => {
    h = usageHarness();
    h.ledger.record(
      usageEvent({
        modelId: UNPRICED,
        modelSlug: 'unpriced',
        attribution: { agentId: AGENT, rootRunId: 'run_u' },
      }),
    );
    h.ledger.record(
      usageEvent({
        modelId: UNPRICED,
        modelSlug: 'unpriced',
        attribution: { agentId: AGENT, rootRunId: 'run_u' },
        status: 'aborted',
        usage: null,
      }),
    );
    const spend = createSpend({ db: h.db });
    const run = spend.spend({ scope: 'run', rootRunId: 'run_u' });
    expect(run.billedMicro).toBe(0);
    expect(run.unpricedRequests).toBeGreaterThanOrEqual(1);
    expect(run.tokens).toBeGreaterThanOrEqual(1_500);
    const hourly = spend.spend({ scope: 'agent-day', agentId: AGENT, day: '2026-01-01' });
    expect(hourly.unpricedRequests).toBe(run.unpricedRequests);
    expect(hourly.tokens).toBeGreaterThanOrEqual(1_500);
  });

  it('refuses a malformed period instead of reading nothing', () => {
    h = usageHarness();
    const spend = createSpend({ db: h.db });
    expect(() => spend.spend({ scope: 'workspace-month', month: 'nope' })).toThrow();
    expect(() => spend.spend({ scope: 'agent-day', agentId: AGENT, day: '2026-1-1' })).toThrow();
  });
});

describe('today', () => {
  it('L21 §5.9.9: the local day only, split by source, top models by tokens', () => {
    h = usageHarness({ start: at(2, 12) });
    h.prices.add(PRICED, flatRule(3_000_000, 15_000_000));
    h.ledger.record(priced({ startedAt: at(1), at: at(1) + 5 })); // yesterday
    h.ledger.record(priced({ startedAt: at(2), at: at(2) + 5 }));
    h.ledger.record(
      priced({ startedAt: at(2), at: at(2) + 6, source: 'subscription', runtime: 'claude-cli' }),
    );
    h.ledger.record(
      usageEvent({
        startedAt: at(2),
        at: at(2) + 7,
        modelId: UNPRICED,
        modelSlug: 'unpriced',
        modelLabel: 'Unpriced',
        usage: { inputTokens: 100, outputTokens: 0 },
      }),
    );
    const today = createToday({ db: h.db, clock: h.clock, timezone: () => 'auto' }).today();
    expect(today.requests).toBe(3);
    expect(today.billedMicro).toBe(10_500);
    expect(today.equivalentMicro).toBe(10_500);
    expect(today.tokens).toBe(3_100);
    expect(today.unpricedRequests).toBe(1);
    expect(today.topModels.map((m) => m.modelId)).toEqual([PRICED, UNPRICED]);
    expect(today.topModels[0]?.share).toBeCloseTo(3_000 / 3_100);
    expect(today.topModels[1]?.billedMicro).toBeNull();
  });

  it('L21 §5.3: a source with only unpriced rows is null, a source with no rows is 0', () => {
    h = usageHarness({ start: at(2, 12) });
    h.ledger.record(
      usageEvent({ startedAt: at(2), at: at(2) + 5, modelId: UNPRICED, modelSlug: 'unpriced' }),
    );
    const today = createToday({ db: h.db, clock: h.clock, timezone: () => 'auto' }).today();
    expect(today.billedMicro).toBeNull();
    expect(today.equivalentMicro).toBe(0);
  });

  it('an empty day is all zeros with no models', () => {
    h = usageHarness();
    const today = createToday({ db: h.db, clock: h.clock, timezone: () => 'auto' }).today();
    expect(today).toMatchObject({ tokens: 0, requests: 0, billedMicro: 0, equivalentMicro: 0 });
    expect(today.topModels).toEqual([]);
  });
});
