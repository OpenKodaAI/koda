import { refuse } from './refuse';
import { zoneOf } from './zone';

/** Five-field cron over a time zone, with the rules of `core/work/automations/cron.ts` (L18 §5.1). */

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;
const MIN_INTERVAL = 5;
/** The longest wait of a schedule that can fire: 29 February over a century without a leap year. */
const HORIZON_DAYS = 9 * 366;
const FIELDS = [
  { name: 'minute', min: 0, max: 59 },
  { name: 'hour', min: 0, max: 23 },
  { name: 'day', min: 1, max: 31 },
  { name: 'month', min: 1, max: 12 },
  { name: 'weekday', min: 0, max: 7 },
] as const;

interface Cron {
  minutes: number[];
  hours: number[];
  onDate(wall: number): boolean;
}

const invalid = (field: string): never => refuse('automation.invalid_cron', { field });

function parseField(text: string, { name, min, max }: (typeof FIELDS)[number]): number[] {
  const values = new Set<number>();
  for (const part of text.split(',')) {
    const match = /^(?:(\*)|(\d{1,2})(?:-(\d{1,2}))?)(?:\/(\d{1,2}))?$/.exec(part);
    if (!match) return invalid(name);
    const [, star, first, last, every] = match;
    const step = every === undefined ? 1 : Number(every);
    const from = star ? min : Number(first);
    const to = star ? max : last !== undefined ? Number(last) : every ? max : from;
    if (step < 1 || from < min || to > max || from > to) return invalid(name);
    for (let value = from; value <= to; value += step) values.add(value);
  }
  return [...values].sort((a, b) => a - b);
}

function parse(text: string): Cron {
  const parts = text.trim().split(/\s+/);
  if (parts.length !== FIELDS.length) return invalid('fields');
  const [minutes = [], hours = [], days = [], months = [], weekdays = []] = FIELDS.map((field, i) =>
    parseField(parts[i] ?? '', field),
  );
  const times = hours.flatMap((hour) => minutes.map((minute) => hour * 60 + minute));
  for (const [i, time] of times.entries())
    if ((times[i + 1] ?? (times[0] ?? 0) + 1_440) - time < MIN_INTERVAL)
      refuse('automation.invalid_cron', { field: 'interval', min: MIN_INTERVAL });
  const any = parts[2]?.startsWith('*') === true || parts[4]?.startsWith('*') === true;
  return {
    minutes,
    hours,
    onDate(wall) {
      const date = new Date(wall);
      if (!months.includes(date.getUTCMonth() + 1)) return false;
      const day = days.includes(date.getUTCDate());
      const weekday =
        weekdays.includes(date.getUTCDay()) || (date.getUTCDay() === 0 && weekdays.includes(7));
      return any ? day && weekday : day || weekday;
    },
  };
}

/** The instants after `after`, soonest first. Lazy: take only what is needed. */
export function* occurrences(text: string, tz: string, after: number): Generator<number> {
  const cron = parse(text);
  const zone = zoneOf(tz);
  const today = Math.floor(zone.wall(after) / DAY) * DAY;
  let last = after;
  for (let day = -1; day <= HORIZON_DAYS; day += 1) {
    const date = today + day * DAY;
    if (!cron.onDate(date)) continue;
    for (const hour of cron.hours)
      for (const minute of cron.minutes) {
        const at = zone.instant(date + hour * HOUR + minute * MINUTE);
        if (at <= last) continue;
        last = at;
        yield at;
      }
  }
}

const iso = (at: number) => new Date(at).toISOString();

export function nextTimes(cron: string, tz: string, after: number, count: number): string[] {
  const found: string[] = [];
  if (count < 1) return found;
  for (const at of occurrences(cron, tz, after)) {
    found.push(iso(at));
    if (found.length === count) break;
  }
  return found;
}

/** Fails for a schedule that is malformed, too frequent or can never fire (30 February). */
export function assertSchedule(cron: string, tz: string, now: number): void {
  if (nextTimes(cron, tz, now, 1).length === 0) invalid('day');
}
