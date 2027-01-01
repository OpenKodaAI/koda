import { nextDayBoundary } from '../kernel';

/**
 * Local buckets (L21 §5.6): `local_bucket` is `YYYY-MM-DDTHH` and `local_weekday` 0 = Monday …
 * 6 = Sunday, both in the workspace time zone at insert. A DST fall-back hour maps both clock
 * hours to one bucket; spring-forward has no bucket for the missing hour.
 */

export interface LocalBucket {
  bucket: string;
  weekday: number;
}

const WEEKDAYS: Readonly<Record<string, number>> = {
  Mon: 0,
  Tue: 1,
  Wed: 2,
  Thu: 3,
  Fri: 4,
  Sat: 5,
  Sun: 6,
};

const formatters = new Map<string, Intl.DateTimeFormat>();

function formatterFor(zone: string): Intl.DateTimeFormat {
  let formatter = formatters.get(zone);
  if (!formatter) {
    formatter = new Intl.DateTimeFormat('en-US', {
      timeZone: zone,
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      hourCycle: 'h23',
      weekday: 'short',
    });
    formatters.set(zone, formatter);
  }
  return formatter;
}

/** True when the runtime knows `zone` as an IANA time zone. */
export function isKnownZone(zone: string): boolean {
  try {
    formatterFor(zone);
    return true;
  } catch {
    return false;
  }
}

/**
 * The zone buckets use: the `timezone` setting, or the machine's zone for `auto` (L26 §5.5). An
 * unknown stored value falls back to the machine's zone rather than failing the insert.
 */
export function resolveZone(setting: string, machineZone: string): string {
  if (setting !== 'auto' && isKnownZone(setting)) return setting;
  return isKnownZone(machineZone) ? machineZone : 'UTC';
}

export function nextLocalDayAt(at: number, zone: string): number {
  return nextDayBoundary(at, (t) => localBucket(t, zone).bucket.slice(0, 10));
}

/** The bucket and weekday of `at` (UTC ms) in `zone`. */
export function localBucket(at: number, zone: string): LocalBucket {
  const parts: Record<string, string> = {};
  for (const part of formatterFor(zone).formatToParts(new Date(at))) parts[part.type] = part.value;
  const { year = '', month = '', day = '', hour = '', weekday = '' } = parts;
  return { bucket: `${year}-${month}-${day}T${hour}`, weekday: WEEKDAYS[weekday] ?? 0 };
}
