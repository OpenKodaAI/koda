import type { Dates } from '@/shared/lib/dates';
import type { ReportFilter, UsageBreakdownRow, UsagePoint, UsageReport } from '@/services';

/**
 * What a chart or a table measures. Billed money (API keys) and the API price of subscription work
 * are two metrics and never one sum (L21 §5.3).
 */
export type UsageMetric = 'tokens' | 'billed' | 'equivalent' | 'requests';
export type MoneyBasis = Extract<UsageMetric, 'billed' | 'equivalent'>;
export type ReportRange = UsageReport['range'];
export type ReportFilters = Pick<ReportFilter, 'agentId' | 'modelId' | 'projectId'>;

export const reportRanges: ReportRange[] = ['24h', '7d', '30d', '90d'];
export const USAGE_METRICS: UsageMetric[] = ['tokens', 'billed', 'equivalent', 'requests'];

const MONEY = { billed: 'billedUsd', equivalent: 'equivalentUsd' } as const;
/** Null: calls were made and none has a price. */
export const moneyOf = (
  row: { billedUsd: number | null; equivalentUsd: number | null },
  basis: MoneyBasis,
): number | null => row[MONEY[basis]];

export const pointTokens = (p: UsagePoint) => p.inputTokens + p.outputTokens + p.cachedTokens;

export function metricValue(p: UsagePoint, metric: UsageMetric): number | null {
  if (metric === 'requests') return p.requests;
  return metric === 'tokens' ? pointTokens(p) : moneyOf(p, metric);
}

/** The `share` and `trend` a table shows (L21 §9). Requests have none of their own. */
export const shareOf = (row: Pick<UsageBreakdownRow, 'share'>, metric: UsageMetric) =>
  row.share[metric === 'requests' ? 'tokens' : metric];
export const trendOf = (row: Pick<UsageBreakdownRow, 'trend'>, metric: UsageMetric) =>
  row.trend[metric === 'requests' ? 'tokens' : metric];

/** Only-subscription work has no bill, so its charts start with the API price. */
export function defaultBasis({ totals }: Pick<UsageReport, 'totals'>): MoneyBasis {
  return totals.billedUsd === 0 && totals.equivalentUsd !== 0 ? 'equivalent' : 'billed';
}
/** Both kinds of money exist, so the reader can choose. */
export const hasBothMoney = ({ totals }: Pick<UsageReport, 'totals'>) =>
  totals.billedUsd !== 0 && totals.equivalentUsd !== 0;

export const isEmptyReport = ({ totals }: Pick<UsageReport, 'totals'>): boolean =>
  totals.requests === 0;

export const activeFilterCount = (filters: ReportFilters): number =>
  [filters.agentId, filters.modelId, filters.projectId].filter(Boolean).length;

/** Axis label for a point: hour for 24h, short date otherwise. */
export function pointLabel(iso: string, range: ReportRange, dates: Dates): string {
  if (range === '24h') return dates.hour(iso);
  // An axis has no room for the "de" of "11 de nov.".
  return dates.day(iso).replace(' de ', ' ');
}

/** Buckets for a sparkline: at most `buckets` sums of the metric. */
export function sparkValues(series: UsagePoint[], pick: (p: UsagePoint) => number, buckets = 14) {
  if (series.length <= buckets) return series.map(pick);
  const size = series.length / buckets;
  return Array.from({ length: buckets }, (_, i) =>
    series.slice(Math.floor(i * size), Math.floor((i + 1) * size)).reduce((t, p) => t + pick(p), 0),
  );
}

/** Sorts an unknown amount below zero. */
export const sortable = (value: number | null) => value ?? -1;
