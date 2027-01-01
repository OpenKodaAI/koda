import type { ProviderUsageRow } from '@koda/contracts/entities/reports';
import type { PlanPeriod, PlanSource } from '../report-ports';
import { addDays, startOf, type Period } from './range';
import { usd } from './views';

/** What a subscription costs in a range (L21 §5.9.3). Only a price that the user typed counts. */

/** The contract holds eight names of the longest kind; the newest come first. */
const NAMES_MAX = 700;
type Plan = NonNullable<ProviderUsageRow['plan']>;
export interface ReportPlans {
  of(connectionId: string): Plan | undefined;
}

const firstOfMonth = (date: string) => `${date.slice(0, 7)}-01`;
const nextMonth = (date: string) => firstOfMonth(addDays(firstOfMonth(date), 31));

/** The months in `[from, to)`: the part of each calendar month that it covers, added up. */
function monthsIn(from: number, to: number, period: Period, zone: string): number {
  let months = 0;
  const last = addDays(period.to.slice(0, 10), 1);
  for (let month = firstOfMonth(period.from); month < last; month = nextMonth(month)) {
    const start = startOf(month, zone);
    const end = startOf(nextMonth(month), zone);
    if (start === null || end === null) continue;
    months += Math.max(0, Math.min(to, end) - Math.max(from, start)) / (end - start);
  }
  return months;
}

export function reportPlans(
  source: Pick<PlanSource, 'periods' | 'windows'>,
  period: Period,
  zone: string,
  now: number,
): ReportPlans {
  const from = startOf(period.buckets[0] ?? period.from, zone) ?? now;
  const last = period.buckets.at(-1) ?? period.to;
  // Every bucket of the range counts whole, so seven days cost seven days of the plan.
  const to =
    last.length === 10
      ? (startOf(addDays(last, 1), zone) ?? now)
      : (startOf(last, zone) ?? now) + 3_600_000;
  const all = source.periods(from, to);
  const windows = source
    .windows()
    .filter((w) => w.used !== null && (w.resetsAt === null || w.resetsAt > now));

  function planOf(connectionId: string, periods: readonly PlanPeriod[]): Plan {
    const latest = [...periods].reverse();
    const priced = periods.filter((p) => p.monthlyMicro !== null);
    const current = priced.filter((p) => p.to === null || p.to > now);
    const cost = priced.reduce(
      (sum, p) =>
        sum +
        (p.monthlyMicro ?? 0) *
          monthsIn(Math.max(from, p.from), Math.min(to, p.to ?? to), period, zone),
      0,
    );
    const [fullest] = windows
      .filter((w) => w.connectionId === connectionId)
      .sort((a, b) => (b.used ?? 0) - (a.used ?? 0));
    return {
      name: [...new Set(latest.flatMap((p) => p.name ?? []))].join(' + ').slice(0, NAMES_MAX),
      monthlyUsd:
        current.length > 0 ? usd(current.reduce((n, p) => n + (p.monthlyMicro ?? 0), 0)) : null,
      costUsd: priced.length > 0 ? usd(Math.round(cost)) : null,
      used: fullest?.used ?? null,
      ...(fullest ? { limitLabel: fullest.label } : {}),
    };
  }
  return {
    of(connectionId) {
      const periods = all.filter((p) => p.connectionId === connectionId);
      return periods.length > 0 ? planOf(connectionId, periods) : undefined;
    },
  };
}
