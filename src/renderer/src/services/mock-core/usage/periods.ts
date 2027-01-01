import type { UsageReport } from '@koda/contracts/entities/reports';

/** The buckets of a report in the time zone of the browser (L21 §5.6). */

export type ReportRange = UsageReport['range'];
export interface Bucket {
  key: string;
  start: number;
}
export interface Period {
  /** Oldest first. */
  buckets: Bucket[];
  from: number;
  /** Not included. */
  to: number;
}

const HOUR = 3_600_000;
const DAYS = { '7d': 7, '30d': 30, '90d': 90 } as const;
const two = (n: number) => String(n).padStart(2, '0');

/** The first instant of the local day, `days` after the one of `at`. */
export function dayStart(at: number, days = 0): number {
  const date = new Date(at);
  return new Date(date.getFullYear(), date.getMonth(), date.getDate() + days).getTime();
}
export function monthStart(at: number, months = 0): number {
  const date = new Date(at);
  return new Date(date.getFullYear(), date.getMonth() + months, 1).getTime();
}
function hourStart(at: number): number {
  const date = new Date(at);
  return at - date.getMinutes() * 60_000 - date.getSeconds() * 1_000 - date.getMilliseconds();
}

export function dayKey(at: number): string {
  const date = new Date(at);
  return `${date.getFullYear()}-${two(date.getMonth() + 1)}-${two(date.getDate())}`;
}
export const hourKey = (at: number) => `${dayKey(at)}T${two(new Date(at).getHours())}`;
export const bucketKey = (range: ReportRange) => (range === '24h' ? hourKey : dayKey);

/** `YYYY-MM-DDTHH:mm:ss±hh:mm`. */
export function localIso(at: number): string {
  const date = new Date(at);
  const offset = -date.getTimezoneOffset();
  const size = Math.abs(offset);
  const time = `${two(date.getHours())}:${two(date.getMinutes())}:${two(date.getSeconds())}`;
  const zone = `${offset < 0 ? '-' : '+'}${two(Math.floor(size / 60))}:${two(size % 60)}`;
  return `${dayKey(at)}T${time}${zone}`;
}

function hours(last: number): Period {
  const buckets: Bucket[] = [];
  for (let start = last - 23 * HOUR; start <= last; start += HOUR) {
    const key = hourKey(start);
    // The hour that a clock repeats is one bucket.
    if (buckets.at(-1)?.key !== key) buckets.push({ key, start });
  }
  return { buckets, from: last - 23 * HOUR, to: last + HOUR };
}

/** The buckets of a range and the same number before them. */
export function periodsOf(range: ReportRange, now: number): { current: Period; previous: Period } {
  if (range === '24h') {
    const last = hourStart(now);
    return { current: hours(last), previous: hours(last - 24 * HOUR) };
  }
  const count = DAYS[range];
  const days = (shift: number): Period => {
    const buckets = Array.from({ length: count }, (_, i) => {
      const start = dayStart(now, i - count + 1 - shift);
      return { key: dayKey(start), start };
    });
    return {
      buckets,
      from: dayStart(now, 1 - count - shift),
      to: dayStart(now, 1 - shift),
    };
  };
  return { current: days(0), previous: days(count) };
}

export const within = <T extends { at: number }>(
  rows: readonly T[],
  { from, to }: Pick<Period, 'from' | 'to'>,
) => rows.filter((row) => row.at >= from && row.at < to);
