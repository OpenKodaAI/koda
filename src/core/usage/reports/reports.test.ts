import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { SessionStepSchema, SessionUsageRowSchema } from '@koda/contracts/entities/reports';
import type { UsageEventInput } from '@koda/contracts/entities/usage';
import { usageEvent, usageHarness, type UsageHarness } from '../testing';
import type { SessionFact, StepFact } from '../report-ports';
import { reportsHarness } from './testing';

/** The reports of L21 §5.9 over calls written by hand. Each default call costs 1,000 micro-USD. */

const NOW = Date.UTC(2026, 5, 15, 12);
const HOUR = 3_600_000;
const DAY = 24 * HOUR;
const PRV = 'prv_01JT0000000000000000000PB1';
const MODEL = `${PRV}:gpt`;
const AGENT = 'agt_01JT0000000000000000000AB1';
const LIMIT = 'agt_01JT0000000000000000000AB2';
const id = (kind: string, n: number) =>
  `${kind}_01JT00000000000000000${String(n).padStart(5, '0')}`;

let h: UsageHarness & ReturnType<typeof reportsHarness>;
let seq = 0;

/** `at` is ms before now. */
function call(ago: number, over: Partial<UsageEventInput> = {}): UsageEventInput {
  seq += 1;
  return usageEvent({
    idempotencyKey: `run_a:${seq}:0:gpt:0`,
    startedAt: NOW - ago,
    at: NOW - ago,
    providerId: PRV,
    providerLabel: 'Work',
    modelId: MODEL,
    usage: { inputTokens: 1_000, outputTokens: 0 },
    ...over,
  });
}
function record(...events: UsageEventInput[]): void {
  h.db.write((tx) => {
    for (const event of events) h.ledger.record(event, tx);
  });
}
const fact = (over: Partial<SessionFact> = {}): SessionFact => ({
  title: 'Fix the login page',
  agentId: AGENT,
  startedAt: NOW - HOUR,
  activeSeconds: 60,
  status: 'completed',
  ...over,
});
const code = (promise: Promise<unknown>) =>
  promise.then(
    () => 'resolved',
    (error: { code?: string }) => error.code,
  );

beforeEach(() => {
  const ledger = usageHarness({ start: NOW, timezone: 'UTC' });
  ledger.prices.add(MODEL, { base: { input: 1_000_000, output: 0 }, currency: 'USD' });
  h = { ...ledger, ...reportsHarness(ledger, 'UTC') };
  h.facts.connections.set(PRV, { brand: 'openai', name: 'Work', local: false });
  h.facts.models.add(MODEL);
});
afterEach(async () => {
  await h.readers.close();
  h.close();
});

describe('usage', () => {
  it('answers an empty ledger with zeros, no trend and no invented name', async () => {
    const report = await h.usage({ range: '7d' });
    expect(report.totals).toMatchObject({ tokens: 0, billedUsd: 0, equivalentUsd: 0 });
    expect(report.totals.trend).toEqual({
      tokens: null,
      billed: null,
      equivalent: null,
      requests: null,
    });
    expect(report.series).toHaveLength(7);
    expect(report.byProvider).toEqual([]);
    expect(report.sessions).toEqual([]);
    expect(report.activityHeatmap.flat()).toEqual(Array(168).fill(0));
  });

  it('L21 AC 16: a trend needs a previous period with a value', async () => {
    record(call(HOUR), call(HOUR));
    const first = await h.usage({ range: '7d' });
    expect(first.totals.trend.billed).toBeNull();
    expect(first.byModel[0]?.trend).toEqual({ tokens: null, billed: null, equivalent: null });
    record(call(8 * DAY));
    const second = await h.usage({ range: '7d' });
    expect(second.totals.trend).toEqual({ tokens: 1, billed: 1, equivalent: null, requests: 1 });
    expect(second.byModel[0]?.trend).toEqual({ tokens: 1, billed: 1, equivalent: null });
  });

  it('L21 AC 33: an hour whose only API calls have no price is unknown, not free', async () => {
    record(
      call(2 * HOUR, { modelId: `${PRV}:new` }),
      call(HOUR, { modelId: `${PRV}:new` }),
      call(HOUR),
    );
    const { series, totals } = await h.usage({ range: '24h' });
    expect(series.map(({ billedUsd }) => billedUsd).slice(-3)).toEqual([null, 0.001, 0]);
    expect(totals).toMatchObject({ billedUsd: 0.001, unpricedRequests: 2, requests: 3 });
  });

  it('L21 AC 33: no pace before a day of the month has passed, then a divisor of whole days', async () => {
    h.facts.now = Date.UTC(2026, 6, 1, 0, 5);
    record(call(0, { at: h.facts.now, startedAt: h.facts.now, providerCostMicro: 1_000_000 }));
    const early = (await h.usage({ range: '7d' })).budget;
    expect(early).toMatchObject({ spent: { billedUsd: 1 }, projected: { billedUsd: null } });
    record(call(0, { at: h.facts.now, startedAt: h.facts.now, providerCostMicro: 1_000_000 }));
    h.facts.now = Date.UTC(2026, 6, 2);
    // $2 on the first day, and 30 days left at $2 each.
    expect((await h.usage({ range: '7d' })).budget.projected.billedUsd).toBe(62);
  });

  it('L21 AC 13: each money component goes on at its own pace of the last seven days', async () => {
    const api = (ago: number, providerCostMicro: number) => call(ago, { providerCostMicro });
    const plan = (ago: number, inputTokens: number) =>
      call(ago, { source: 'subscription', usage: { inputTokens, outputTokens: 0 } });
    record(
      api(12 * DAY, 1_234_567), // 3 June, before the last seven days
      api(6 * DAY + 11 * HOUR, 777_777), // 9 June, 01:00, the first of them
      api(HOUR, 1_000_001),
      api(20 * DAY, 9_000_000), // 26 May, another month
      plan(13 * DAY, 5_000_000), // 2 June
      plan(5 * DAY, 3_333_333), // 10 June
    );
    const { spent, projected } = (await h.usage({ range: '7d' })).budget;
    expect(spent).toEqual({ billedUsd: 3.012345, equivalentUsd: 8.333333 });
    // It is noon on 15 June: 6.5 days have passed of the last seven, and 15.5 of the month are left.
    // Billed: 3,012,345 + 1,777,778 / 6.5 × 15.5. Equivalent: 8,333,333 + 3,333,333 / 6.5 × 15.5.
    expect(projected).toEqual({ billedUsd: 7.251662, equivalentUsd: 16.28205 });
  });

  it('L21 AC 9 and AC 10: a CLI turn is one request and one turn, from its reported delta', async () => {
    const turn = { runtime: 'codex', source: 'subscription', calls: null } as const;
    record(call(HOUR, turn), call(HOUR, turn));
    expect((await h.usage({ range: '24h' })).totals).toMatchObject({
      requests: 2,
      cliTurns: 2,
      billedUsd: 0,
      equivalentUsd: 0.002,
    });
  });

  it('L21 AC 21: subscription work costs nothing and shows what the API would have charged', async () => {
    record(call(HOUR, { source: 'subscription' }));
    const { totals, byProvider } = await h.usage({ range: '7d' });
    expect(totals).toMatchObject({ billedUsd: 0, equivalentUsd: 0.001 });
    expect(byProvider[0]?.share).toEqual({ billed: 0, equivalent: 1, tokens: 1 });
  });

  it('L21 AC 22: prorates the price that the user typed over the days it covers', async () => {
    record(call(HOUR, { source: 'subscription' }));
    const period = {
      connectionId: PRV,
      credentialId: 'crd_1',
      name: 'Max',
      monthlyMicro: 100_000_000,
      // June 1 to 16 of the 30 days from May 17 to June 15.
      from: Date.UTC(2026, 5, 1),
      to: null,
    };
    h.facts.periods.push(period);
    const planOf = async () => (await h.usage({ range: '30d' })).byProvider[0]?.plan;
    expect(await planOf()).toEqual({ name: 'Max', monthlyUsd: 100, costUsd: 50, used: null });
    // The login is gone; what it cost stays.
    h.facts.periods.splice(0, 1, { ...period, to: Date.UTC(2026, 5, 7) });
    expect(await planOf()).toMatchObject({ monthlyUsd: null, costUsd: 20 });
    h.facts.periods.splice(0, 1, { ...period, monthlyMicro: null });
    expect(await planOf()).toMatchObject({ monthlyUsd: null, costUsd: null });
  });

  it('names what is gone by its last name, and says so when there is none', async () => {
    h.facts.connections.clear();
    h.facts.agents.set(AGENT, { name: 'Ada' });
    record(
      call(HOUR, { attribution: { agentId: AGENT, projectId: 'rep_gone' } }),
      call(HOUR, { providerId: null, modelId: 'device:bge', source: 'local' }),
    );
    const report = await h.usage({ range: '7d' });
    expect(report.byProvider).toMatchObject([
      { id: PRV, label: 'Work', local: false },
      { id: 'device', label: null, brand: null, local: true },
    ]);
    expect(report.byAgent.map((r) => [r.id, r.label])).toEqual([
      [AGENT, 'Ada'],
      ['system', null],
    ]);
    expect(report.byProject.map((r) => [r.id, r.label])).toEqual([
      ['rep_gone', null],
      ['none', null],
    ]);
  });

  it('refuses a filter that nobody knows, and takes one that only the ledger knows', async () => {
    expect(await code(h.reports.usage({ range: '7d', agentId: AGENT }))).toBe(
      'usage.invalid_filter',
    );
    record(call(200 * DAY, { attribution: { agentId: AGENT } }));
    expect((await h.usage({ range: '7d', agentId: AGENT })).totals.requests).toBe(0);
    expect(
      await code(h.reports.series({ range: '7d', dimension: 'model', id: `${PRV}:nope` })),
    ).toBe('usage.invalid_filter');
  });

  it('ends with the caller', async () => {
    const gone = new AbortController();
    gone.abort();
    expect(await code(h.reports.usage({ range: '7d' }, gone.signal))).toBe('rpc.cancelled');
  });
});

describe('sessions', () => {
  it('L21 AC 18: pages name each session once, newest first, and stop asking when full', async () => {
    for (let n = 0; n < 250; n++) {
      record(call(HOUR, { attribution: { sessionId: id('ses', n) } }));
      // Every tenth session belongs to a conversation that was deleted.
      if (n % 10 > 0) h.facts.sessions.set(id('ses', n), fact({ title: `Session ${n}` }));
    }
    const seen: string[] = [];
    let cursor: string | undefined;
    let pages = 0;
    do {
      const page = await h.reports.sessions({
        range: '7d',
        limit: 40,
        ...(cursor ? { cursor } : {}),
      });
      seen.push(...page.items.map((row) => SessionUsageRowSchema.parse(row).id));
      cursor = page.nextCursor ?? undefined;
      pages += 1;
      // A session that starts between two pages moves nothing.
      const late = id('ses', 1_000 + pages);
      record(call(0, { attribution: { sessionId: late } }));
      h.facts.sessions.set(late, fact());
    } while (cursor);
    expect(pages).toBe(6);
    expect(seen).toEqual(
      Array.from({ length: 250 }, (_, n) => n)
        .filter((n) => n % 10 > 0)
        .map((n) => id('ses', n))
        .reverse(),
    );
    expect(Math.max(...h.facts.asked)).toBe(100);
  });

  it('reads a session as one unit, also outside the range, and names its biggest model', async () => {
    const attribution = { sessionId: id('ses', 1) };
    record(
      call(20 * DAY, { attribution, usage: { inputTokens: 9_000, outputTokens: 0 } }),
      call(HOUR, { attribution, modelId: `${PRV}:new` }),
    );
    h.facts.sessions.set(id('ses', 1), fact({ status: 'stopped' }));
    const { items } = await h.reports.sessions({ range: '7d' });
    expect(items).toEqual([
      {
        id: id('ses', 1),
        title: 'Fix the login page',
        agentId: AGENT,
        modelId: MODEL,
        startedAt: '2026-06-15T11:00:00.000Z',
        durationSeconds: 60,
        tokens: 10_000,
        billedUsd: 0.009,
        equivalentUsd: 0,
        status: 'stopped',
      },
    ]);
  });

  it('filters by status and by a part of the title, whatever its case', async () => {
    const facts = [
      fact(),
      fact({ status: 'failed' }),
      fact({ title: 'Release', status: 'failed' }),
    ];
    facts.forEach((one, n) => {
      record(call(HOUR, { attribution: { sessionId: id('ses', n) } }));
      h.facts.sessions.set(id('ses', n), one);
    });
    const ids = async (query: Parameters<typeof h.reports.sessions>[0]) =>
      (await h.reports.sessions(query)).items.map((row) => row.id);
    expect(await ids({ range: '7d', status: 'failed' })).toEqual([id('ses', 2), id('ses', 1)]);
    expect(await ids({ range: '7d', status: 'failed', query: ' LOGIN ' })).toEqual([id('ses', 1)]);
    expect(await ids({ range: '7d', query: '100%' })).toEqual([]);
    expect(await code(h.reports.sessions({ range: '7d', cursor: 'bm90IGFuIGlk' }))).toBe(
      'rpc.invalid_input',
    );
  });

  it('L21 AC 19: each step has its kind and its usage, and the rest is the overhead', async () => {
    const sessionId = id('ses', 1);
    const runId = id('run', 1);
    const tools = {
      1: [{ name: 'update_plan', classes: [] }],
      2: [{ name: 'edit_file', classes: [] }],
      3: [{ name: 'shell', classes: [], command: ['pnpm', 'test'] as const }],
      4: [{ name: 'read_file', classes: [] }],
      5: [],
    } as const;
    const steps = Object.entries(tools).map(([n, called]): StepFact => ({
      id: id('stp', Number(n)),
      runId,
      kind: 'model',
      startedAt: NOW - HOUR + Number(n) * 10_000,
      endedAt: NOW - HOUR + Number(n) * 10_000 + 2_500,
      failed: n === '5',
      tools: called,
    }));
    h.facts.steps.set(sessionId, steps);
    h.facts.sessions.set(sessionId, fact());
    const attribution = { sessionId, runId, rootRunId: runId };
    record(
      ...steps.map((step) => call(HOUR, { attribution: { ...attribution, stepId: step.id } })),
      call(HOUR - 35_000, { attribution, purpose: 'compaction' }),
      call(HOUR, { attribution, purpose: 'title' }),
      // The engine no longer has this step.
      call(HOUR, { attribution: { ...attribution, stepId: id('stp', 99) } }),
    );
    const { steps: rows, overhead } = await h.reports.sessionSteps(sessionId);
    expect(rows.map((row) => SessionStepSchema.parse(row).kind)).toEqual([
      'plan',
      'edit',
      'test',
      'context',
      'tool',
      'reply',
    ]);
    expect(rows.map((row) => row.failed)).toEqual([false, false, false, false, false, true]);
    expect(rows[0]).toMatchObject({ tokens: 1_000, billedUsd: 0.001, durationSeconds: 2.5 });
    expect(overhead).toMatchObject({ tokens: 2_000, requests: 2 });
    const whole = (await h.reports.sessions({ range: '7d' })).items[0];
    const sum = rows.reduce((n, row) => n + row.tokens, overhead.tokens);
    expect(sum).toBe(whole?.tokens);
    expect(await code(h.reports.sessionSteps(id('ses', 7)))).toBe('usage.not_found');
  });
});

describe('export and cost', () => {
  it('L21 AC 17: one line for each call in the range, with the two amounts apart', async () => {
    h.facts.agents.set(LIMIT, { name: 'Bo' });
    record(
      ...Array.from({ length: 2_100 }, (_, n) =>
        call(HOUR, { attribution: { agentId: n % 3 ? AGENT : LIMIT } }),
      ),
      call(HOUR, { providerLabel: '=cmd, "x"', source: 'subscription' }),
      call(9 * DAY),
    );
    const { value } = await h.reports.export({ range: '7d' });
    const [head = '', ...lines] = (h.facts.files[0] ?? '').trimEnd().split('\r\n');
    expect(value).toEqual({ blobId: 'blob1', rows: 2_101, truncated: false });
    expect(lines).toHaveLength(2_101);
    const columns = head.split(',');
    expect(columns).toContain('billed_usd');
    expect(columns).toContain('equivalent_usd');
    expect(columns.filter((name) => /cost_usd|total_usd|spend/.test(name))).toEqual([]);
    // Text that a spreadsheet would run as a formula stays text.
    expect(lines.at(-1)).toContain(`"'=cmd, ""x"""`);
    expect(lines.at(-1)).toContain('0.000000,0.001000');
    const one = await h.reports.export({ range: '7d', agentId: LIMIT });
    expect(one.value.rows).toBe(700);
  });

  it('L21 AC 17: says that calls of the range are already deleted', async () => {
    record(call(50 * DAY), call(HOUR));
    h.db.conn.exec(`delete from usage_events where at < ${NOW - 30 * DAY}`);
    h.facts.frozenBefore = '2026-05-20T00';
    expect((await h.reports.export({ range: '7d' })).value).toMatchObject({ truncated: false });
    expect((await h.reports.export({ range: '90d' })).value).toMatchObject({
      rows: 1,
      truncated: true,
    });
  });

  it('L21 AC 25: the cost of a tree, an automation run, a task or a session is its raw sum', async () => {
    const old = '01HT0000000000000000000001';
    for (const [key, kind] of [
      ['rootRunId', 'run'],
      ['automationRunId', 'arn'],
      ['taskId', 'tsk'],
      ['sessionId', 'ses'],
    ] as const) {
      const subject = `${kind}_${old}`;
      const attribution = {
        runId: id('run', 5),
        rootRunId: id('run', 5),
        [key]: subject,
      };
      record(
        call(HOUR, { attribution }),
        call(HOUR, { attribution, source: 'subscription' }),
        call(HOUR, { attribution, modelId: `${PRV}:new` }),
      );
      expect(await h.reports.costOf({ [key]: subject } as never)).toMatchObject({
        billedUsd: 0.001,
        equivalentUsd: 0.001,
        unpricedRequests: 1,
        requests: 3,
        truncated: false,
      });
    }
    h.facts.frozenBefore = '2026-06-01T00';
    // Work that began before the bound may have lost calls. Newer work has all of them.
    expect(await h.reports.costOf({ taskId: `tsk_${old}` })).toMatchObject({ truncated: true });
    const recent = h.ids.ulid();
    expect(await h.reports.costOf({ taskId: `tsk_${recent}` })).toMatchObject({
      requests: 0,
      billedUsd: 0,
      truncated: false,
    });
  });

  it('gives an agent its last seven days', async () => {
    const attribution = { agentId: AGENT } as const;
    record(
      call(HOUR, { attribution }),
      call(DAY, { attribution, modelId: `${PRV}:new` }),
      call(8 * DAY, { attribution }),
      call(HOUR),
    );
    expect(await h.reports.agentStats(AGENT)).toEqual({
      tokensThisWeek: 2_000,
      billedThisWeekUsd: 0.001,
      equivalentThisWeekUsd: 0,
      costPartial: true,
      tokensByDay: [0, 0, 0, 0, 0, 1_000, 1_000],
    });
  });
});
