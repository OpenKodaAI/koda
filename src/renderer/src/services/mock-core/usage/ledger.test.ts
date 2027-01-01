import { afterEach, beforeEach, expect, it, onTestFinished, vi } from 'vitest';
import { createMockCore, fixtureId } from '..';
import { STATUS_COALESCE_MS } from '../handlers/status';
import { SYNC_RUN_MS } from '../simulator/machine';
import { reportOf } from './report';
import { sessionPage } from './sessions';

/** The mock answers `reports.*` and the bar from one ledger, with the rules of the Core (L21 §5.9). */

beforeEach(() => {
  vi.useFakeTimers({ now: new Date('2026-11-18T15:20:00') });
});
afterEach(() => {
  vi.useRealTimers();
});

function open(query = '') {
  const core = createMockCore({ params: new URLSearchParams(`live=off&${query}`) });
  onTestFinished(() => core.dispose());
  return core;
}
const sum = (values: readonly (number | null)[]) =>
  values.reduce<number>((total, value) => total + (value ?? 0), 0);

it('gives every row of the history its own id', () => {
  const ids = open()
    .sim.usage.rows()
    .map((row) => row.id);
  expect(ids.length).toBeGreaterThan(1_000);
  expect(new Set(ids).size).toBe(ids.length);
});

it.each(['24h', '7d', '30d', '90d'] as const)(
  'adds up the same totals in every part of a %s report',
  async (range) => {
    const { client } = open();
    const report = await client.reports.usage({ range });
    const { totals } = report;
    expect(totals.tokens).toBe(totals.inputTokens + totals.outputTokens + totals.cachedTokens);
    for (const rows of [report.byProvider, report.byModel, report.byAgent, report.byProject]) {
      expect(sum(rows.map((row) => row.tokens))).toBe(totals.tokens);
      expect(sum(rows.map((row) => row.requests))).toBe(totals.requests);
      expect(sum(rows.map((row) => row.billedUsd))).toBeCloseTo(totals.billedUsd ?? NaN, 5);
      expect(sum(rows.map((row) => row.equivalentUsd))).toBeCloseTo(totals.equivalentUsd ?? NaN, 5);
    }
    expect(sum(report.series.map((day) => day.billedUsd))).toBeCloseTo(totals.billedUsd ?? NaN, 5);
    const [day] = report.series.slice(-1);
    expect(sum(Object.values(day?.billedByProvider ?? {}))).toBeCloseTo(day?.billedUsd ?? NaN, 5);
  },
);

it('narrows every part to a filter, and refuses an id that nothing used', async () => {
  const { client } = open();
  const agentId = fixtureId('agt', 'juno');
  const [all, own] = await Promise.all([
    client.reports.usage({ range: '30d' }),
    client.reports.usage({ range: '30d', agentId }),
  ]);
  const row = all.byAgent.find((agent) => agent.id === agentId);
  expect(own.totals).toMatchObject({ tokens: row?.tokens, billedUsd: row?.billedUsd });
  expect(own.byAgent).toHaveLength(1);
  const series = await client.reports.series({ range: '30d', dimension: 'agent', id: agentId });
  expect(series).toEqual(own.series);
  await expect(
    client.reports.usage({ range: '30d', agentId: fixtureId('agt', 'nobody') }),
  ).rejects.toMatchObject({ code: 'usage.invalid_filter' });
});

it('keeps an unknown amount apart from no work', () => {
  const core = open();
  const [api] = core.sim.usage.rows().filter((row) => row.source === 'api');
  if (!api) throw new Error('the demo has no API call');
  const now = Date.now();
  const report = (rows: (typeof api)[]) => reportOf(core.state, rows, { range: '7d' }, now).totals;
  expect(report([{ ...api, at: now, micro: null }])).toMatchObject({
    billedUsd: null,
    equivalentUsd: 0,
    unpricedRequests: 1,
  });
  expect(report([])).toMatchObject({ billedUsd: 0, equivalentUsd: 0, tokens: 0 });
});

it('pages the sessions and adds the steps of one up to its row', async () => {
  const { client } = open();
  const seen: string[] = [];
  let cursor: string | undefined;
  do {
    const page = await client.reports.sessions({
      range: '7d',
      limit: 7,
      ...(cursor && { cursor }),
    });
    seen.push(...page.items.map((row) => row.id));
    cursor = page.nextCursor ?? undefined;
  } while (cursor);
  const whole = await client.reports.sessions({ range: '7d', limit: 100 });
  expect(seen).toEqual(whole.items.map((row) => row.id));
  for (const row of whole.items) {
    const { steps, overhead } = await client.reports.sessionSteps({ sessionId: row.id });
    expect(sum([...steps, overhead].map((part) => part.tokens))).toBe(row.tokens);
    expect(sum([...steps, overhead].map((part) => part.billedUsd))).toBeCloseTo(
      row.billedUsd ?? 0,
      5,
    );
  }
  const running = await client.reports.sessions({ range: '24h', status: 'running' });
  expect(running.items).toHaveLength(2);
  expect(() => sessionPage([], [], { cursor: 'gone' }, () => undefined, 0)).toThrow();
});

it('exports one line for each call of the range', async () => {
  const { client, state } = open();
  const { value } = await client.reports.export({ range: '24h', format: 'csv' });
  const file = state.files.blobs.get(value.blobId);
  const lines = new TextDecoder().decode(file?.bytes).trimEnd().split('\r\n');
  expect(lines).toHaveLength(value.rows + 1);
  expect(lines[0]).toContain('billed_usd,equivalent_usd');
  expect(value.rows).toBeGreaterThan(0);
  expect(file?.mime).toBe('text/csv');
});

it('answers an empty workspace with zeros, and no machine that it cannot measure', async () => {
  const { client } = open('seed=empty');
  const report = await client.reports.usage({ range: '7d' });
  expect(report.totals).toMatchObject({ tokens: 0, billedUsd: 0, equivalentUsd: 0 });
  expect(report.budget.projected).toEqual({ billedUsd: 0, equivalentUsd: 0 });
  expect(await client.status.snapshot({})).toMatchObject({
    memoryBytes: null,
    sampledAt: null,
    hostsTotal: 1,
    sync: 'none',
    usage: [],
  });
});

it('sets an alert rule and gives the week of an agent', async () => {
  const { client } = open();
  const providerId = fixtureId('prv', 'anthropic');
  await client.usage.setAlertRule({ providerId, threshold: 0.9 });
  const limits = await client.reports.limits({});
  expect(limits.find((row) => row.providerId === providerId)?.rule).toEqual({
    enabled: true,
    threshold: 0.9,
  });
  const agentId = fixtureId('agt', 'rune');
  const [stats, report] = await Promise.all([
    client.usage.agentStats({ agentId }),
    client.reports.usage({ range: '7d', agentId }),
  ]);
  expect(stats).toMatchObject({
    tokensThisWeek: report.totals.tokens,
    billedThisWeekUsd: 0,
    equivalentThisWeekUsd: report.totals.equivalentUsd,
  });
  expect(sum(stats.tokensByDay)).toBe(stats.tokensThisWeek);
});

it('starts a sync once, lists the processes and opens only a listed port', async () => {
  const { client } = open();
  const [first, again] = [
    await client.status.syncNow({ kinds: ['forge'] }),
    await client.status.syncNow({ kinds: ['forge'] }),
  ];
  expect([first.value.started, again.value.started]).toEqual([2, 0]);
  expect((await client.status.snapshot({})).sync).toBe('syncing');
  await vi.advanceTimersByTimeAsync(SYNC_RUN_MS);
  expect((await client.status.snapshot({})).sync).toBe('synced');
  const [snapshot, processes] = await Promise.all([
    client.status.snapshot({}),
    client.status.processes({}),
  ]);
  expect(sum(processes.map((row) => row.bytes))).toBe(snapshot.memoryBytes);
  await expect(client.status.openPort({ port: 3_000 })).resolves.toMatchObject({
    value: { ok: true },
  });
  await expect(client.status.openPort({ port: 81 })).rejects.toMatchObject({
    code: 'status.port_not_listed',
  });
});

it('follows the focus of a window, and sends a full item when the branch goes away', async () => {
  const { client, state } = open();
  const tree = [...state.code.repos.values()].flatMap((repo) => repo.worktrees)[0];
  if (!tree) throw new Error('the demo has no worktree');
  const controller = new AbortController();
  const clientId = 'window';
  const frames = (
    await client.status.watch(
      { clientId, visible: true, focused: true },
      { signal: controller.signal },
    )
  )[Symbol.asyncIterator]();
  const next = async () => {
    const item = frames.next();
    await vi.advanceTimersByTimeAsync(STATUS_COALESCE_MS);
    return (await item).value;
  };
  expect(await next()).toHaveProperty('full');
  await client.status.setFocus({ clientId, worktreeId: tree.id });
  expect(await next()).toMatchObject({ patch: { branch: tree.branch, worktreeId: tree.id } });
  await client.status.setFocus({ clientId });
  const item = await next();
  expect(item).toHaveProperty('full');
  expect(item).not.toHaveProperty('full.branch');
  controller.abort();
});
