import { ProviderBrandSchema } from '@koda/contracts/entities/provider';
import type {
  ProviderUsageRow,
  Usage,
  UsageBreakdownRow,
  UsagePoint,
  UsageReport,
} from '@koda/contracts/entities/reports';
import { idSchema } from '@koda/contracts/schemas/ids';
import type { NameSource } from '../report-ports';
import type { GroupRow, PointRow } from '../reads/hours';
import type { ProviderGroup, ReportData } from '../reads/report';
import type { Tally } from '../reads/tally';
import type { ReportPlans } from './plans';
import { localIso, startOf, type Period } from './range';

/** Sums in micro-USD become the views of a report (L21 §5.9.1 to §5.9.5). */

export const usd = (micro: number | null): number | null => (micro === null ? null : micro / 1e6);

export function usageOf(t: Tally): Usage {
  return {
    tokens: t.tokens,
    inputTokens: t.input,
    outputTokens: t.output,
    cachedTokens: t.cached,
    requests: t.requests,
    cliTurns: t.cliTurns,
    billedUsd: usd(t.billed),
    equivalentUsd: usd(t.equivalent),
    unpricedRequests: t.unpriced,
    estimatedRequests: t.estimated,
  };
}

const part = (value: number | null, total: number | null) => (total ? (value ?? 0) / total : 0);
const change = (now: number | null, before: number | null | undefined) =>
  before && now !== null ? (now - before) / before : null;

const shareOf = (one: Tally, total: Tally) => ({
  billed: part(one.billed, total.billed),
  equivalent: part(one.equivalent, total.equivalent),
  tokens: part(one.tokens, total.tokens),
});
const trendOf = (now: Tally, before: Tally | null) => ({
  tokens: change(now.tokens, before?.tokens),
  billed: change(now.billed, before?.billed),
  equivalent: change(now.equivalent, before?.equivalent),
});

export function totalsOf(data: ReportData): UsageReport['totals'] {
  const { total, previous } = data;
  return {
    ...usageOf(total),
    activeAgents: data.activeAgents,
    cacheHitRate: part(total.cached, total.input + total.cached),
    trend: { ...trendOf(total, previous), requests: change(total.requests, previous.requests) },
  };
}

export function pointsOf(period: Period, rows: readonly PointRow[], zone: string): UsagePoint[] {
  const found = new Map(rows.map((row) => [row.bucket, row]));
  return period.buckets.map((bucket) => {
    const row = found.get(bucket);
    const { tally, providers = [] } = row ?? {};
    const money = (key: 'billed' | 'equivalent') =>
      Object.fromEntries(providers.map((p) => [p.id || 'device', usd(p.tally[key])]));
    // Only a day that the zone skipped has no start.
    const at = startOf(bucket, zone) ?? Date.parse(`${bucket.slice(0, 10)}T00:00:00Z`);
    return {
      date: localIso(at, zone),
      inputTokens: tally?.input ?? 0,
      outputTokens: tally?.output ?? 0,
      cachedTokens: tally?.cached ?? 0,
      requests: tally?.requests ?? 0,
      billedUsd: usd(tally?.billed ?? (tally ? null : 0)),
      equivalentUsd: usd(tally?.equivalent ?? (tally ? null : 0)),
      billedByProvider: money('billed'),
      equivalentByProvider: money('equivalent'),
    };
  });
}

/** Billed money first, then the API price, then tokens. The id makes the order complete. */
const bySpend = (a: GroupRow, b: GroupRow) =>
  (b.tally.billed ?? 0) - (a.tally.billed ?? 0) ||
  (b.tally.equivalent ?? 0) - (a.tally.equivalent ?? 0) ||
  b.tally.tokens - a.tally.tokens ||
  (a.id < b.id ? -1 : 1);

export function providersOf(
  data: ReportData,
  names: Pick<NameSource, 'connections'>,
  plans: ReportPlans,
): ProviderUsageRow[] {
  const known = names.connections(data.providers.map(({ id }) => id).filter(Boolean));
  const rowOf = (row: ProviderGroup): ProviderUsageRow => {
    const usage = { ...usageOf(row.tally), share: shareOf(row.tally, data.total) };
    if (row.id === '') return { ...usage, id: 'device', brand: null, label: null, local: true };
    const now = known.get(row.id);
    const plan = plans.of(row.id);
    return {
      ...usage,
      id: idSchema('prv').parse(row.id),
      brand: now?.brand ?? ProviderBrandSchema.safeParse(row.brand).data ?? null,
      label: now?.name ?? (row.label || null),
      local: now?.local ?? row.local,
      ...(plan ? { plan } : {}),
    };
  };
  return [...data.providers].sort(bySpend).map(rowOf);
}

const used = ({ tally: t }: GroupRow) =>
  t.requests > 0 || t.tokens > 0 || t.unpriced > 0 || !!t.billed || !!t.equivalent;

/** `other` is the id of the row whose calls have none. */
function breakdown(
  rows: readonly GroupRow[],
  total: Tally,
  other: string,
  nameOf: (row: GroupRow) => { label: string | null; sublabel?: string | undefined },
): UsageBreakdownRow[] {
  return rows
    .filter(used)
    .sort(bySpend)
    .map((row) => {
      const { label, sublabel } = nameOf(row);
      return {
        ...usageOf(row.tally),
        id: row.id || other,
        label,
        ...(sublabel ? { sublabel } : {}),
        share: shareOf(row.tally, total),
        trend: trendOf(row.tally, row.previous),
      };
    });
}

export function breakdownsOf(data: ReportData, names: Pick<NameSource, 'agents' | 'projects'>) {
  const ids = (rows: readonly GroupRow[]) => rows.map(({ id }) => id).filter(Boolean);
  const agents = names.agents(ids(data.agents));
  const projects = names.projects(ids(data.projects));
  return {
    byModel: breakdown(data.models, data.total, 'none', ({ id, label }) => ({
      label: label || null,
      // `<connection>:<slug>`, and a slug may have a colon of its own.
      sublabel: id.slice(id.indexOf(':') + 1),
    })),
    byAgent: breakdown(data.agents, data.total, 'system', ({ id }) => ({
      label: agents.get(id)?.name ?? null,
      sublabel: agents.get(id)?.role,
    })),
    byProject: breakdown(data.projects, data.total, 'none', ({ id }) => ({
      label: projects.get(id)?.name ?? null,
      sublabel: projects.get(id)?.slug,
    })),
  };
}

export function heatmapOf(hours: readonly number[]): number[][] {
  const most = Math.max(...hours, 0);
  return Array.from({ length: 7 }, (_, day) =>
    hours.slice(day * 24, day * 24 + 24).map((count) => part(count, most)),
  );
}
