import { afterEach, beforeEach, expect, it } from 'vitest';
import { createUsageReader, type UsageReader } from './reader';
import { flatRule, usageEvent, usageHarness, type UsageHarness } from './testing';

const AGENT = 'agt_01JT000000000000000000AG01' as const;
const OTHER = 'agt_01JT000000000000000000AG02' as const;
const PRICED = 'prv_01JT0000000000000000000PA1:priced';
const at = (day: number, hour = 10) => Date.UTC(2026, 0, day, hour);

let h: UsageHarness;
let reader: UsageReader;
beforeEach(() => {
  h = usageHarness({ start: at(10), zone: 'UTC' });
  h.prices.add(PRICED, flatRule(3_000_000, 15_000_000));
  reader = createUsageReader({ db: h.db, clock: h.clock, timezone: () => 'auto' });
});
afterEach(() => h.close());

type Event = Parameters<typeof usageEvent>[0];
/** 1,000 tokens in and 500 out: 10,500 micro-USD when the model has a price. */
const record = (attribution: NonNullable<Event>['attribution'], over: Event = {}) =>
  h.ledger.record(usageEvent({ attribution, ...over }));
const priced = { modelId: PRICED, modelSlug: 'priced', modelLabel: 'Priced' };

it('R4124: a tree and an automation run add up every call made for them, and nothing else', () => {
  record({ runId: 'run_a', rootRunId: 'run_a', automationRunId: 'arn_1' }, priced);
  record({ runId: 'run_b', rootRunId: 'run_a', automationRunId: 'arn_1' }, priced);
  record({ runId: 'run_c', rootRunId: 'run_c' }, priced);
  const expected = {
    billedMicro: 21_000,
    equivalentMicro: 0,
    tokens: 3_000,
    requests: 2,
    unpricedRequests: 0,
  };
  expect(reader.costOfTree('run_a')).toEqual(expected);
  expect(reader.costOfAutomationRun('arn_1')).toEqual(expected);
  expect(reader.costOfTree('run_none')).toMatchObject({ billedMicro: 0, requests: 0 });
});

it('R4124: a cost without a price is unknown, and a partly priced one says so', () => {
  record({ rootRunId: 'run_a' });
  expect(reader.costOfTree('run_a')).toMatchObject({ billedMicro: null, unpricedRequests: 1 });
  record({ rootRunId: 'run_a' }, priced);
  expect(reader.costOfTree('run_a')).toMatchObject({ billedMicro: 10_500, unpricedRequests: 1 });
});

it("L21 §5.9.10: an agent's window holds whole local days, oldest first", () => {
  for (const [day, agentId] of [
    [3, AGENT],
    [4, AGENT],
    [10, AGENT],
    [10, AGENT],
    [10, OTHER],
  ] as const)
    record({ agentId }, { ...priced, startedAt: at(day), at: at(day) + 5 });
  expect(reader.agentTotals(AGENT, 7)).toEqual({
    billedMicro: 31_500,
    equivalentMicro: 0,
    tokens: 4_500,
    requests: 3,
    unpricedRequests: 0,
    tokensByDay: [1_500, 0, 0, 0, 0, 0, 3_000],
  });
});
