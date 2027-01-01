import { nextDayBoundary } from '../../kernel';

/** Due dates: a day upstream, the first moment of that day in the user's time zone here (§5.10.3). */

const HOUR = 3_600_000;

export function dayOf(at: number, zone: string): string {
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone: zone,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).formatToParts(at);
  const part = (type: string) => parts.find((value) => value.type === type)?.value ?? '';
  return `${part('year')}-${part('month')}-${part('day')}`;
}

/** Null for a text that is no day. */
export function startOfDay(day: string, zone: string): number | null {
  const utc = /^\d{4}-\d\d-\d\d$/.test(day) ? Date.parse(`${day}T00:00:00Z`) : NaN;
  if (!Number.isFinite(utc)) return null;
  // No zone is more than 14 hours ahead, so this is a moment before the day everywhere.
  let at = utc - 15 * HOUR;
  for (let step = 0; step < 4; step += 1) {
    at = nextDayBoundary(at, (time) => dayOf(time, zone));
    if (dayOf(at, zone) === day) return at;
  }
  return null;
}
