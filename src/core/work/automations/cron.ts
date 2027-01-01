import { isKodaError, KodaError } from '../../kernel';
import { zoneOf, type Zone } from './zone';

/**
 * Five-field cron over a time zone (L18 §5.1, §5.3, ADR 0188). An occurrence carries its nominal
 * wall time, which is what makes a repeated hour fire once.
 */

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;
export const MIN_INTERVAL_MINUTES = 5;
/** The longest wait of a schedule that can fire: 29 February over a century without a leap year. */
const HORIZON_DAYS = 9 * 366;

const FIELDS = [
  { name: 'minute', min: 0, max: 59 },
  { name: 'hour', min: 0, max: 23 },
  { name: 'day', min: 1, max: 31 },
  { name: 'month', min: 1, max: 12 },
  // 0 and 7 are both Sunday.
  { name: 'weekday', min: 0, max: 7 },
] as const;

export interface Cron {
  minutes: readonly number[];
  hours: readonly number[];
  /** Whether the wall-clock date has an occurrence. */
  onDate(wall: number): boolean;
  /** Every hour: such a schedule follows elapsed time and also fires in a repeated hour. */
  everyHour: boolean;
}

export interface Occurrence {
  at: number;
  /** `YYYY-MM-DDTHH:mm` as written in the schedule; null when it fires every hour. */
  local: string | null;
}

const invalid = (field: string): KodaError =>
  new KodaError('automation.invalid_cron', { params: { field } });

function parseField(text: string, { name, min, max }: (typeof FIELDS)[number]): Set<number> {
  const values = new Set<number>();
  for (const part of text.split(',')) {
    const match = /^(?:(\*)|(\d{1,2})(?:-(\d{1,2}))?)(?:\/(\d{1,2}))?$/.exec(part);
    if (!match) throw invalid(name);
    const [, star, first, last, every] = match;
    const step = every === undefined ? 1 : Number(every);
    const from = star ? min : Number(first);
    // `5/15` means from 5 to the end of the field.
    const to = star ? max : last !== undefined ? Number(last) : every ? max : from;
    if (step < 1 || from < min || to > max || from > to) throw invalid(name);
    for (let value = from; value <= to; value += step) values.add(value);
  }
  return values;
}

const sorted = (values: ReadonlySet<number>) => [...values].sort((a, b) => a - b);

function assertInterval(minutes: readonly number[], hours: readonly number[]): void {
  const times = hours.flatMap((hour) => minutes.map((minute) => hour * 60 + minute));
  const first = times[0] ?? 0;
  for (const [i, time] of times.entries()) {
    const next = times[i + 1] ?? first + 24 * 60;
    if (next - time < MIN_INTERVAL_MINUTES)
      throw new KodaError('automation.invalid_cron', {
        params: { field: 'interval', min: MIN_INTERVAL_MINUTES },
      });
  }
}

/** Throws `automation.invalid_cron` with the field that is wrong. */
export function parseCron(text: string): Cron {
  const parts = text.trim().split(/\s+/);
  if (parts.length !== FIELDS.length) throw invalid('fields');
  const [minute, hour, day, month, weekday] = FIELDS.map((field, i) =>
    parseField(parts[i] ?? '', field),
  ) as [Set<number>, Set<number>, Set<number>, Set<number>, Set<number>];
  if (weekday.has(7)) weekday.add(0);
  const anyDay = parts[2]?.startsWith('*') === true;
  const anyWeekday = parts[4]?.startsWith('*') === true;
  const minutes = sorted(minute);
  const hours = sorted(hour);
  assertInterval(minutes, hours);
  return {
    minutes,
    hours,
    everyHour: hours.length === 24,
    onDate(wall) {
      const date = new Date(wall);
      if (!month.has(date.getUTCMonth() + 1)) return false;
      const onDay = day.has(date.getUTCDate());
      const onWeekday = weekday.has(date.getUTCDay());
      // The rule of cron: with both fields given, a day that matches either of them counts.
      return anyDay || anyWeekday ? onDay && onWeekday : onDay || onWeekday;
    },
  };
}

const startOfDay = (wall: number) => Math.floor(wall / DAY) * DAY;

/** Fixed hours: the nominal times of each date, each at the first instant that shows it. */
function* atFixedHours(cron: Cron, zone: Zone, after: number): Generator<Occurrence> {
  const today = startOfDay(zone.wall(after));
  let last = after;
  for (let day = -1; day <= HORIZON_DAYS; day += 1) {
    const date = today + day * DAY;
    if (!cron.onDate(date)) continue;
    for (const hour of cron.hours) {
      for (const minute of cron.minutes) {
        const wall = date + hour * HOUR + minute * MINUTE;
        const at = zone.instant(wall);
        // Two times inside one gap share the first instant after it, and it fires once.
        if (at <= last) continue;
        last = at;
        yield { at, local: new Date(wall).toISOString().slice(0, 16) };
      }
    }
  }
}

/** Every hour: walks real time in quarters, the finest step a zone offset has. */
function* atEveryHour(cron: Cron, zone: Zone, after: number): Generator<Occurrence> {
  const QUARTER = 15 * MINUTE;
  const end = after + HORIZON_DAYS * DAY;
  let from = Math.floor(after / QUARTER) * QUARTER;
  while (from <= end) {
    const wall = zone.wall(from);
    if (!cron.onDate(wall)) {
      // Stops short of midnight by more than any clock change moves it.
      const left = startOfDay(wall) + DAY - wall - 2 * HOUR;
      from += Math.max(QUARTER, Math.floor(left / QUARTER) * QUARTER);
      continue;
    }
    const minute = new Date(wall).getUTCMinutes();
    for (const value of cron.minutes) {
      const at = from + (value - minute) * MINUTE;
      if (value >= minute && value < minute + 15 && at > after) yield { at, local: null };
    }
    from += QUARTER;
  }
}

/** The occurrences after an instant, soonest first. Lazy: take only what is needed. */
export function occurrences(cron: Cron, tz: string, after: number): Generator<Occurrence> {
  const zone = zoneOf(tz);
  return cron.everyHour ? atEveryHour(cron, zone, after) : atFixedHours(cron, zone, after);
}

export function nextOccurrence(cron: string, tz: string, after: number): Occurrence | null {
  const next = occurrences(parseCron(cron), tz, after).next();
  return next.done ? null : next.value;
}

/** Fails for a schedule that is malformed, too frequent or can never fire (30 February). */
export function assertSchedule(cron: string, tz: string, now: number): void {
  if (!nextOccurrence(cron, tz, now)) throw invalid('day');
}

/** What a stored schedule answers. A damaged one has no times, and hides nothing else (§6). */
export function ifReadable<T>(read: () => T, otherwise: T): T {
  try {
    return read();
  } catch (error) {
    if (isKodaError(error)) return otherwise;
    throw error;
  }
}

/** At most `count` occurrences in `(after, until]`, soonest first. */
export function occurrencesUntil(
  cron: string,
  tz: string,
  { after, until, count = Infinity }: { after: number; until: number; count?: number },
): Occurrence[] {
  const found: Occurrence[] = [];
  for (const occurrence of occurrences(parseCron(cron), tz, after)) {
    if (occurrence.at > until || found.length >= count) break;
    found.push(occurrence);
  }
  return found;
}
