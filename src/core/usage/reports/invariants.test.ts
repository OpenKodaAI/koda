import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type {
  UsageBreakdownRow,
  UsagePoint,
  UsageReport,
  Usage,
} from '@koda/contracts/entities/reports';
import type { UsageEventInput } from '@koda/contracts/entities/usage';
import { createSpend } from '../spend';
import { usageHarness, type UsageHarness } from '../testing';
import { FLAT, MODELS, ROWS, TIERED, generated } from '../testing-ledger';
import { periodsOf, type ReportRange } from './range';
import { reportsHarness } from './testing';

/** L21 §5.10, invariants 1 to 4, 8 and 11: the reports against the raw ledger. */

const ZONE = 'America/New_York';
const AGENT = 'agt_01JT0000000000000000000AB1';
const PROJECT = 'rep_01JT0000000000000000000RB2';

/** Mid-year, and the days on which the clock of the zone moves. */
const CASES: readonly [ReportRange, number][] = [
  ['24h', Date.UTC(2026, 10, 1, 16)],
  ['24h', Date.UTC(2026, 2, 8, 20)],
  ['7d', Date.UTC(2026, 10, 3, 12)],
  ['30d', Date.UTC(2026, 6, 20, 3)],
  ['90d', Date.UTC(2026, 10, 2, 5)],
];

type Harness = UsageHarness & ReturnType<typeof reportsHarness>;
const open: Harness[] = [];

function ledgerOf(events: readonly UsageEventInput[]): Harness {
  const h = usageHarness({
    timezone: ZONE,
    estimator: {
      estimate: (e) => ({ inputTokens: e.idempotencyKey.length * 10, outputTokens: 7 }),
    },
  });
  h.prices.add(MODELS.tiered, TIERED);
  h.prices.add(MODELS.flat, FLAT);
  h.prices.add(MODELS.device, { base: { input: 20_000, output: 0 }, currency: 'USD' });
  h.db.write((tx) => {
    for (const event of events) h.ledger.record(event, tx);
  });
  const all = { ...h, ...reportsHarness(h, ZONE) };
  open.push(all);
  return all;
}

const events: UsageEventInput[] = [];
let h: Harness;
beforeAll(() => {
  for (let i = 0; i < ROWS; i++) events.push(generated(i));
  h = ledgerOf(events);
}, 120_000);
afterAll(async () => {
  for (const one of open) {
    await one.readers.close();
    one.close();
  }
});

const micro = (usd: number | null) => Math.round((usd ?? 0) * 1e6);
const COUNTS = ['tokens', 'requests', 'cliTurns', 'unpricedRequests', 'estimatedRequests'] as const;
function sums(rows: readonly Usage[]) {
  const total: Record<string, number> = { billed: 0, equivalent: 0 };
  for (const row of rows) {
    total.billed = (total.billed ?? 0) + micro(row.billedUsd);
    total.equivalent = (total.equivalent ?? 0) + micro(row.equivalentUsd);
    for (const key of COUNTS) total[key] = (total[key] ?? 0) + row[key];
  }
  return total;
}
const addUp = <T>(rows: readonly T[], of: (row: T) => number) =>
  rows.reduce((n, row) => n + of(row), 0);

/** The raw ledger over the range, without the projection. */
function raw(range: ReportRange, now: number, where = '1 = 1') {
  const { from, to } = periodsOf(range, now, ZONE).current;
  return h.db.conn
    .prepare(
      `select ifnull(sum(case when source = 'api' then cost_micro end), 0) as billed,
         ifnull(sum(case when source = 'subscription' then cost_micro end), 0) as equivalent,
         ifnull(sum(tokens_total), 0) as tokens, ifnull(sum(coalesce(calls, 1)), 0) as requests,
         ifnull(sum(calls is null), 0) as cliTurns,
         ifnull(sum(cost_micro is null), 0) as unpricedRequests,
         ifnull(sum(estimated), 0) as estimatedRequests
       from usage_events where local_bucket between ? and ? and ${where}`,
    )
    .get(from, to) as Record<string, number>;
}

describe.each(CASES)('a report of %s at %i', (range, now) => {
  let report: UsageReport;
  let points: readonly UsagePoint[];
  beforeAll(async () => {
    h.facts.now = now;
    report = await h.usage({ range });
    points = report.series;
  });

  it('L21 AC 14 invariants 1 and 2: every list adds up to the totals and to the raw ledger', () => {
    const expected = raw(range, now);
    expect(expected.requests).toBeGreaterThan(range === '24h' ? 5 : 100);
    expect(sums([report.totals])).toEqual(expected);
    for (const rows of [report.byProvider, report.byModel, report.byAgent, report.byProject])
      expect(sums(rows)).toEqual(expected);
    expect(addUp(points, (p) => micro(p.billedUsd))).toBe(expected.billed);
    expect(addUp(points, (p) => micro(p.equivalentUsd))).toBe(expected.equivalent);
    expect(addUp(points, (p) => p.requests)).toBe(expected.requests);
    expect(addUp(points, (p) => p.inputTokens + p.outputTokens + p.cachedTokens)).toBe(
      report.totals.tokens,
    );
  });

  it('L21 AC 14 invariant 3: the provider parts of the points add up to each provider', () => {
    const ids = new Set(points.flatMap((p) => Object.keys(p.billedByProvider)));
    expect([...ids].sort()).toEqual(report.byProvider.map(({ id }) => id).sort());
    for (const row of report.byProvider) {
      expect(addUp(points, (p) => micro(p.billedByProvider[row.id] ?? 0))).toBe(
        micro(row.billedUsd),
      );
      expect(addUp(points, (p) => micro(p.equivalentByProvider[row.id] ?? 0))).toBe(
        micro(row.equivalentUsd),
      );
    }
  });

  it('L21 AC 14 invariant 4: the heatmap holds every request in its hour of the week', () => {
    const { from, to } = periodsOf(range, now, ZONE).current;
    const hours = h.db.conn
      .prepare(
        `select local_weekday as day, cast(substr(local_bucket, 12, 2) as int) as hour,
           sum(coalesce(calls, 1)) as n
         from usage_events where local_bucket between ? and ? group by 1, 2`,
      )
      .all(from, to) as { day: number; hour: number; n: number }[];
    const most = Math.max(...hours.map(({ n }) => n));
    const cells = report.activityHeatmap.map((row) => row.map((cell) => Math.round(cell * most)));
    const expected = cells.map((row) => row.map(() => 0));
    for (const { day, hour, n } of hours) (expected[day] ?? [])[hour] = n;
    expect(cells).toEqual(expected);
    expect(addUp(cells.flat(), (n) => n)).toBe(report.totals.requests);
  });

  it('L21 AC 26: input, output and cached tokens are all the tokens of a row', () => {
    const rows: Usage[] = [
      report.totals,
      ...report.byProvider,
      ...report.byModel,
      ...report.byAgent,
      ...report.byProject,
    ];
    expect(
      rows.filter((r) => r.inputTokens + r.outputTokens + r.cachedTokens !== r.tokens),
    ).toEqual([]);
  });

  it('gives each point its bucket, and a row of a list its own points', async () => {
    const { buckets } = periodsOf(range, now, ZONE).current;
    expect(points.map(({ date }) => date.slice(0, buckets[0]?.length))).toEqual(buckets);
    const row = report.byAgent.find(({ id }) => id !== 'system');
    const own = await h.reports.series({ range, dimension: 'agent', id: row?.id ?? '' });
    expect(addUp(own, (p) => micro(p.billedUsd))).toBe(micro(row?.billedUsd ?? null));
    expect(addUp(own, (p) => p.requests)).toBe(row?.requests);
    const system = await h.reports.series({ range, dimension: 'agent', id: 'system' });
    const none = report.byAgent.find(({ id }) => id === 'system');
    expect(addUp(system, (p) => p.requests)).toBe(none?.requests ?? 0);
  });
});

it('L21 AC 14 invariant 8: a filter gives the report of a ledger with only its calls', async () => {
  const now = Date.UTC(2026, 10, 2, 5);
  const match = (e: UsageEventInput) =>
    e.attribution?.agentId === AGENT &&
    e.attribution.projectId === PROJECT &&
    e.modelId === MODELS.tiered;
  const only = ledgerOf(events.filter(match));
  only.facts.now = now;
  h.facts.now = now;
  const query = { agentId: AGENT, projectId: PROJECT, modelId: MODELS.tiered } as const;
  for (const range of ['7d', '30d', '90d'] as const) {
    const { budget: _all, ...filtered } = await h.usage({ range, ...query });
    const { budget: _own, ...alone } = await only.usage({ range });
    expect(filtered).toEqual(alone);
    expect(filtered.totals.requests).toBe(
      raw(
        range,
        now,
        `agent_id = '${AGENT}' and project_id = '${PROJECT}' and model_id = '${MODELS.tiered}'`,
      ).requests,
    );
  }
});

it('L21 AC 14 invariant 11: the spend of a day and of a month is the sum of their raw calls', () => {
  const { spend } = createSpend({ db: h.db });
  const one = (where: string) =>
    h.db.conn
      .prepare(
        `select ifnull(sum(billed_micro), 0) as billedMicro,
           ifnull(sum(equivalent_micro), 0) as equivalentMicro,
           sum(cost_micro is null) as unpricedRequests, sum(estimated) as estimatedRequests
         from usage_events where ${where}`,
      )
      .get();
  for (const month of ['2026-03', '2026-07', '2026-11'])
    expect(spend({ scope: 'workspace-month', month })).toMatchObject(
      one(`local_bucket like '${month}%'`) as object,
    );
  for (const day of ['2026-03-08', '2026-07-14', '2026-11-01'])
    expect(spend({ scope: 'agent-day', agentId: AGENT, day })).toMatchObject(
      one(`local_bucket like '${day}%' and agent_id = '${AGENT}'`) as object,
    );
});

it('shares and trends compare each amount with its own total and its own past', async () => {
  h.facts.now = Date.UTC(2026, 6, 20, 3);
  const { totals, byModel } = await h.usage({ range: '30d' });
  const { previous } = periodsOf('30d', h.facts.now, ZONE);
  const before = h.db.conn
    .prepare(
      `select model_id as id, sum(billed_micro) as billed, sum(tokens_total) as tokens
         from usage_events where local_bucket between ? and ? group by model_id`,
    )
    .all(previous.from, previous.to) as { id: string; billed: number; tokens: number }[];
  const row = byModel.find(({ id }) => id === MODELS.tiered) as UsageBreakdownRow;
  const past = before.find(({ id }) => id === MODELS.tiered);
  expect(row.share.billed).toBeCloseTo((row.billedUsd ?? 0) / (totals.billedUsd ?? 1), 12);
  expect(row.trend.billed).toBeCloseTo(
    (micro(row.billedUsd) - (past?.billed ?? 0)) / (past?.billed ?? 1),
    9,
  );
  expect(totals.trend.tokens).toBeCloseTo(
    totals.tokens / addUp(before, ({ tokens }) => tokens) - 1,
    9,
  );
});
