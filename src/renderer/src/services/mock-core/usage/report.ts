import type {
  ProviderUsageRow,
  UsageBreakdownRow,
  UsagePoint,
  UsageReport,
} from '@koda/contracts/entities/reports';
import type { MockState } from '../state';
import {
  bucketKey,
  dayStart,
  localIso,
  monthStart,
  periodsOf,
  within,
  type Period,
  type ReportRange,
} from './periods';
import { planOf } from './plans';
import { groupRows, tallyOf, usageOf, usd, type LedgerRow, type Tally } from './rows';

/** `reports.usage` from the rows of the ledger, with the rules of L21 §5.9. */

export interface ReportIds {
  agentId?: string;
  modelId?: string;
  projectId?: string;
}
const NO_ID = { provider: 'device', model: 'none', agent: 'system', project: 'none' } as const;
export type Dimension = keyof typeof NO_ID;
export const COLUMN = {
  provider: (row: LedgerRow) => row.providerId ?? NO_ID.provider,
  model: (row: LedgerRow) => row.modelId || NO_ID.model,
  agent: (row: LedgerRow) => row.agentId ?? NO_ID.agent,
  project: (row: LedgerRow) => row.projectId ?? NO_ID.project,
} satisfies Record<Dimension, (row: LedgerRow) => string>;

export const matching = (rows: readonly LedgerRow[], ids: ReportIds) =>
  rows.filter(
    (row) =>
      (ids.agentId === undefined || row.agentId === ids.agentId) &&
      (ids.modelId === undefined || row.modelId === ids.modelId) &&
      (ids.projectId === undefined || row.projectId === ids.projectId),
  );

const part = (value: number | null, total: number | null) => (total ? (value ?? 0) / total : 0);
const change = (now: number | null, before: number | null) =>
  before && now !== null ? (now - before) / before : null;
const shareOf = (one: Tally, total: Tally) => ({
  billed: part(one.billed, total.billed),
  equivalent: part(one.equivalent, total.equivalent),
  tokens: part(one.tokens, total.tokens),
});
const trendOf = (now: Tally, before: Tally) => ({
  tokens: change(now.tokens, before.tokens),
  billed: change(now.billed, before.billed),
  equivalent: change(now.equivalent, before.equivalent),
});

export function pointsOf(range: ReportRange, period: Period, rows: readonly LedgerRow[]) {
  const key = bucketKey(range);
  const groups = groupRows(rows, (row) => key(row.at));
  return period.buckets.map((bucket): UsagePoint => {
    const own = groups.get(bucket.key) ?? [];
    const usage = usageOf(own);
    const providers = [...groupRows(own, COLUMN.provider)].map(
      ([id, calls]) => [id, tallyOf(calls)] as const,
    );
    return {
      date: localIso(bucket.start),
      inputTokens: usage.inputTokens,
      outputTokens: usage.outputTokens,
      cachedTokens: usage.cachedTokens,
      requests: usage.requests,
      billedUsd: usage.billedUsd,
      equivalentUsd: usage.equivalentUsd,
      billedByProvider: Object.fromEntries(providers.map(([id, t]) => [id, usd(t.billed)])),
      equivalentByProvider: Object.fromEntries(providers.map(([id, t]) => [id, usd(t.equivalent)])),
    };
  });
}

interface Group {
  id: string;
  rows: LedgerRow[];
  tally: Tally;
}
/** Billed money first, then the API price, then tokens. */
const bySpend = (a: Group, b: Group) =>
  (b.tally.billed ?? 0) - (a.tally.billed ?? 0) ||
  (b.tally.equivalent ?? 0) - (a.tally.equivalent ?? 0) ||
  b.tally.tokens - a.tally.tokens ||
  (a.id < b.id ? -1 : 1);

function breakdown(
  rows: readonly LedgerRow[],
  before: readonly LedgerRow[],
  dimension: Dimension,
  nameOf: (group: Group) => { label: string | null; sublabel?: string },
): UsageBreakdownRow[] {
  const total = tallyOf(rows);
  const previous = groupRows(before, COLUMN[dimension]);
  return [...groupRows(rows, COLUMN[dimension])]
    .map(([id, own]): Group => ({ id, rows: own, tally: tallyOf(own) }))
    .sort(bySpend)
    .map((group) => ({
      ...usageOf(group.rows),
      id: group.id,
      ...nameOf(group),
      share: shareOf(group.tally, total),
      trend: trendOf(group.tally, tallyOf(previous.get(group.id) ?? [])),
    }));
}

function providersOf(state: MockState, rows: readonly LedgerRow[], period: Period) {
  const total = tallyOf(rows);
  const groups = groupRows(rows, COLUMN.provider);
  return [...groups]
    .map(([id, own]): Group => ({ id, rows: own, tally: tallyOf(own) }))
    .sort(bySpend)
    .map((group): ProviderUsageRow => {
      const usage = { ...usageOf(group.rows), share: shareOf(group.tally, total) };
      const connection = state.providers.connections.find((row) => row.id === group.id);
      if (group.id === NO_ID.provider)
        return { ...usage, id: 'device', brand: null, label: null, local: true };
      const plan = planOf(state, group.id, period);
      return {
        ...usage,
        id: group.id as `prv_${string}`,
        brand: connection?.brand ?? null,
        label: connection?.name ?? null,
        local: group.rows.length > 0 && group.rows.every((row) => row.source === 'local'),
        ...(plan ? { plan } : {}),
      };
    });
}

function heatmapOf(rows: readonly LedgerRow[]): number[][] {
  const cells = Array.from({ length: 7 }, () => Array.from({ length: 24 }, () => 0));
  for (const row of rows) {
    const date = new Date(row.at);
    const day = cells[(date.getDay() + 6) % 7];
    if (day) day[date.getHours()] = (day[date.getHours()] ?? 0) + (row.calls ?? 1);
  }
  const most = Math.max(...cells.flat());
  return cells.map((day) => day.map((count) => part(count, most)));
}

/**
 * The calendar month of the workspace and where it is heading, or null before a day of it has passed
 * (§5.9.7). No filter changes it.
 */
export function budgetOf(state: MockState, rows: readonly LedgerRow[], now: number) {
  const today = dayStart(now);
  const first = monthStart(now);
  const month = tallyOf(within(rows, { from: first, to: now + 1 }));
  const day = new Date(now).getDate() - 1;
  const passed = (now - today) / (dayStart(now, 1) - today);
  const recent = tallyOf(within(rows, { from: Math.max(first, dayStart(now, -6)), to: now + 1 }));
  const remaining = new Date(monthStart(now, 1) - 1).getDate() - day - passed;
  const projected = (key: 'billed' | 'equivalent') => {
    const spent = month[key];
    if (day + passed < 1 || spent === null) return null;
    const pace = (recent[key] ?? 0) / Math.max(1, Math.min(day, 6) + passed);
    return usd(Math.round(spent + pace * remaining));
  };
  const budget = state.policy.budgets.find((row) => row.scope === 'workspace-month' && row.enabled);
  return {
    monthlyLimitUsd: usd(budget?.limitMicroUsd ?? null),
    basis: budget?.basis ?? ('billable' as const),
    spent: { billedUsd: usd(month.billed), equivalentUsd: usd(month.equivalent) },
    projected: { billedUsd: projected('billed'), equivalentUsd: projected('equivalent') },
  };
}

export function reportOf(
  state: MockState,
  ledger: readonly LedgerRow[],
  { range, ...ids }: { range: ReportRange } & ReportIds,
  now: number,
): Omit<UsageReport, 'sessions'> {
  const all = matching(ledger, ids);
  const { current, previous } = periodsOf(range, now);
  const rows = within(all, current);
  const before = within(all, previous);
  const total = tallyOf(rows);
  const past = tallyOf(before);
  return {
    range,
    totals: {
      ...usageOf(rows),
      activeAgents: new Set(rows.flatMap((row) => row.agentId ?? [])).size,
      cacheHitRate: part(total.cached, total.input + total.cached),
      trend: { ...trendOf(total, past), requests: change(total.requests, past.requests) },
    },
    series: pointsOf(range, current, rows),
    byProvider: providersOf(state, rows, current),
    byModel: breakdown(rows, before, 'model', ({ id, rows: [row] }) => ({
      label: row?.modelLabel || null,
      sublabel: id.slice(id.indexOf(':') + 1),
    })),
    byAgent: breakdown(rows, before, 'agent', ({ id }) => {
      const agent = state.agents.find((candidate) => candidate.id === id);
      return { label: agent?.name ?? null, ...(agent ? { sublabel: agent.role } : {}) };
    }),
    byProject: breakdown(rows, before, 'project', ({ id }) => {
      const repo = state.code.repos.get(id);
      return {
        label: repo?.name ?? null,
        ...(repo ? { sublabel: `${repo.owner}/${repo.name}` } : {}),
      };
    }),
    activityHeatmap: heatmapOf(rows),
    budget: budgetOf(state, ledger, now),
  };
}
