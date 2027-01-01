import type { UsageReport } from '@koda/contracts/entities/reports';
import { localBucket, nextLocalDayAt } from '../buckets';
import type { ReportData } from '../reads/report';
import type { Span, Tally } from '../reads/tally';
import type { ReportsDeps } from '../report-ports';
import { addDays, startOf } from './range';
import { usd } from './views';

/** The budget of the calendar month and where it is heading (L21 §5.5, §5.9.7, R4405). */

export interface BudgetMonth {
  month: Span;
  /** The days of this month among today and the six before it. */
  recent: Span;
  /** The days of `recent` that have passed. Today counts as the part that has. */
  elapsed: number;
  /** With the rest of today. */
  remaining: number;
  /** A day of the month has passed. */
  ready: boolean;
}

export function budgetMonth(now: number, zone: string): BudgetMonth {
  const today = localBucket(now, zone).bucket.slice(0, 10);
  const first = `${today.slice(0, 7)}-01`;
  const days = new Date(
    Date.UTC(Number(today.slice(0, 4)), Number(today.slice(5, 7)), 0),
  ).getUTCDate();
  const before = Number(today.slice(8)) - 1;
  const start = startOf(today, zone) ?? now;
  const passed = (now - start) / (nextLocalDayAt(now, zone) - start);
  const span = (from: string): Span => ({ from: `${from}T00`, to: `${today}T23` });
  return {
    month: span(first),
    recent: span(before < 6 ? first : addDays(today, -6)),
    elapsed: Math.min(before, 6) + passed,
    remaining: days - before - passed,
    ready: before + passed >= 1,
  };
}

/** Micro-USD at the end of the month at the pace of the last days, or null. */
export function projected(
  { elapsed, remaining, ready }: BudgetMonth,
  data: Pick<ReportData, 'month' | 'recentDays'>,
  key: keyof Pick<Tally, 'billed' | 'equivalent'>,
): number | null {
  const spent = data.month[key];
  if (!ready || spent === null) return null;
  const recent = data.recentDays.reduce((sum, { tally }) => sum + (tally[key] ?? 0), 0);
  return Math.round(spent + (recent / Math.max(1, elapsed)) * remaining);
}

export function budgetOf(
  month: BudgetMonth,
  data: Pick<ReportData, 'month' | 'recentDays'>,
  { limitMicro, basis }: ReturnType<ReportsDeps['budget']>,
): UsageReport['budget'] {
  return {
    monthlyLimitUsd: usd(limitMicro),
    basis,
    spent: { billedUsd: usd(data.month.billed), equivalentUsd: usd(data.month.equivalent) },
    projected: {
      billedUsd: usd(projected(month, data, 'billed')),
      equivalentUsd: usd(projected(month, data, 'equivalent')),
    },
  };
}
