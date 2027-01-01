/**
 * Every date and time that a screen shows (L26 §5.5): in the person's language, with the order, the
 * clock and the zone that they chose. Components take them from `useDates()`.
 */
export interface DateChoice {
  locale: string;
  /** `auto` writes a date the way the language does. */
  dateFormat?: 'auto' | 'dmy' | 'mdy' | 'ymd';
  /** `auto` is the clock of the language, until the Core has said what the setting is. */
  timeFormat?: 'auto' | '12h' | '24h';
  /** An IANA name. `auto`, or a name that this system does not know, is the zone of this computer. */
  timezone?: string;
}

type Moment = string | number | Date;

export interface DayOptions {
  /** With it, a day of another year says its year. */
  now?: Moment;
  weekday?: 'short' | 'long';
  /** Adds the time of day. */
  time?: boolean;
}

export interface Dates {
  locale: string;
  /** The IANA name of the zone the texts are in. */
  readonly zone: string;
  /** "9:12 AM", "09:12". */
  time: (at: Moment) => string;
  /** The time with its seconds. */
  exactTime: (at: Moment) => string;
  /** The hour of an axis: "6 AM", "06". */
  hour: (at: Moment) => string;
  /** The hour a clock of the zone shows, 0 to 23. */
  hourOf: (at: Moment) => number;
  /** "Dec 24, 2026", "24/12/2026". */
  date: (at: Moment) => string;
  /** "Dec 24, 2026, 3:30 PM". */
  dateTime: (at: Moment) => string;
  /** The short form of a list: "Dec 24", "24/12", "Mon, Dec 24, 3:30 PM". */
  day: (at: Moment, options?: DayOptions) => string;
  /** The time, with its day when that is not today: "9:12 AM", then "Dec 26, 9:12 AM". */
  moment: (at: Moment, now: Moment) => string;
  /** What says when something changed: the time of today, else the day. */
  timeOrDay: (at: Moment, now: Moment) => string;
  /**
   * Compact relative time for lists: "now", "6m", "3h", "2d", then the day. Portuguese spells it
   * "há 6 min", "há 3 h", "há 2 d", because a bare "15h" reads as a time of day there.
   */
  relative: (at: Moment, now: Moment) => string;
  /** Names of days and months written out, which only the language decides. */
  words: (at: Moment, options: Intl.DateTimeFormatOptions) => string;
  /** `YYYY-MM-DD` of a moment; undefined for a text that is no time. */
  dayKey: (at: Moment) => string | undefined;
  /** The moment that a clock of the zone shows `time` (`HH:MM`) on `day` (`YYYY-MM-DD`). */
  momentOf: (day: string, time: string) => Date;
  /** The same choices in another zone. A day without a time, as a due date, is read in `UTC`. */
  in: (zone: string) => Dates;
}

const formatters = new Map<string, Intl.DateTimeFormat>();

/** A formatter costs far more to make than to use, and a transcript asks for hundreds. */
function formatter(locale: string, options: Intl.DateTimeFormatOptions): Intl.DateTimeFormat {
  const key = locale + JSON.stringify(options);
  const known = formatters.get(key) ?? new Intl.DateTimeFormat(locale, options);
  formatters.set(key, known);
  return known;
}

const ZONE_FRESH_MS = 1_000;
let zone: { name: string; at: number } | undefined;

/**
 * Asked again after a second: a computer that travels gets another zone while Koda is open, and a
 * board asks for it once per card.
 */
export function zoneOfThisComputer(): string {
  const now = performance.now();
  // A clock that went back is one of a test.
  if (!zone || now < zone.at || now - zone.at > ZONE_FRESH_MS)
    zone = { name: new Intl.DateTimeFormat().resolvedOptions().timeZone, at: now };
  return zone.name;
}

function isZone(zone: string | undefined): zone is string {
  if (!zone || zone === 'auto') return false;
  try {
    return formatter('en-US', { timeZone: zone }) !== undefined;
  } catch {
    return false;
  }
}

const pad = (value: number, width = 2) => String(value).padStart(width, '0');

/** What a calendar and a clock in `zone` show at `at`. */
function wall(at: number, zone: string) {
  const part: Partial<Record<Intl.DateTimeFormatPartTypes, number>> = {};
  const format = formatter('en-US', {
    timeZone: zone,
    calendar: 'gregory',
    numberingSystem: 'latn',
    hourCycle: 'h23',
    year: 'numeric',
    month: 'numeric',
    day: 'numeric',
    hour: 'numeric',
    minute: 'numeric',
    second: 'numeric',
  });
  for (const { type, value } of format.formatToParts(at)) part[type] = Number(value);
  const { year = 0, month = 1, day = 1, hour = 0, minute = 0, second = 0 } = part;
  return { year, month, day, asUtc: Date.UTC(year, month - 1, day, hour, minute, second) };
}

function ago(seconds: number, locale: string): string | undefined {
  const pt = locale.startsWith('pt');
  if (seconds < 45) return pt ? 'agora' : 'now';
  if (seconds < 3600) {
    const minutes = Math.round(seconds / 60);
    return pt ? `há ${minutes} min` : `${minutes}m`;
  }
  if (seconds < 86_400) {
    const hours = Math.round(seconds / 3600);
    return pt ? `há ${hours} h` : `${hours}h`;
  }
  if (seconds >= 7 * 86_400) return undefined;
  const days = Math.round(seconds / 86_400);
  return pt ? `há ${days} d` : `${days}d`;
}

export function createDates(choice: DateChoice): Dates {
  const { locale, dateFormat = 'auto', timeFormat = 'auto' } = choice;
  const chosen = isZone(choice.timezone) ? choice.timezone : undefined;
  const zone = () => chosen ?? zoneOfThisComputer();
  const cycle =
    timeFormat === 'auto'
      ? formatter(locale, { hour: 'numeric' }).resolvedOptions().hourCycle
      : timeFormat === '24h'
        ? 'h23'
        : 'h12';
  const long = cycle === 'h23' || cycle === 'h24';
  const clock = {
    hour: long ? '2-digit' : 'numeric',
    ...(timeFormat === 'auto' ? {} : { hourCycle: cycle }),
  } as const;
  const words = (at: Moment, options: Intl.DateTimeFormatOptions) =>
    formatter(locale, { ...options, timeZone: zone() }).format(new Date(at));
  const dayKey = (at: Moment) => {
    const time = new Date(at).getTime();
    if (Number.isNaN(time)) return undefined;
    const { year, month, day } = wall(time, zone());
    return `${pad(year, 4)}-${pad(month)}-${pad(day)}`;
  };
  /** The numbers of a date in the order the person chose. */
  const numbers = (at: Moment, withYear: boolean) => {
    const [year = '', month = '', day = ''] = (dayKey(at) ?? '').split('-');
    if (dateFormat === 'ymd') return [...(withYear ? [year] : []), month, day].join('-');
    const order = dateFormat === 'dmy' ? [day, month] : [month, day];
    return [...order, ...(withYear ? [year] : [])].join('/');
  };
  const time = (at: Moment) => words(at, { ...clock, minute: '2-digit' });
  const date = (at: Moment) =>
    dateFormat === 'auto' ? words(at, { dateStyle: 'medium' }) : numbers(at, true);
  const day = (at: Moment, options: DayOptions = {}) => {
    const { now, weekday } = options;
    const withYear = now !== undefined && dayKey(at)?.slice(0, 4) !== dayKey(now)?.slice(0, 4);
    if (dateFormat === 'auto')
      return words(at, {
        ...(weekday ? { weekday } : {}),
        month: 'short',
        day: 'numeric',
        ...(withYear ? { year: 'numeric' } : {}),
        ...(options.time ? { ...clock, minute: '2-digit' } : {}),
      });
    return [
      ...(weekday ? [words(at, { weekday })] : []),
      numbers(at, withYear),
      ...(options.time ? [time(at)] : []),
    ].join(', ');
  };
  return {
    locale,
    get zone() {
      return zone();
    },
    time,
    exactTime: (at) => words(at, { ...clock, minute: '2-digit', second: '2-digit' }),
    hour: (at) => words(at, clock),
    hourOf: (at) => new Date(wall(new Date(at).getTime(), zone()).asUtc).getUTCHours(),
    date,
    dateTime: (at) =>
      dateFormat === 'auto' && timeFormat === 'auto'
        ? words(at, { dateStyle: 'medium', timeStyle: 'short' })
        : `${date(at)}, ${time(at)}`,
    day,
    moment: (at, now) => (dayKey(at) === dayKey(now) ? time(at) : day(at, { now, time: true })),
    timeOrDay: (at, now) => (dayKey(at) === dayKey(now) ? time(at) : day(at, { now })),
    relative: (at, now) =>
      ago((new Date(now).getTime() - new Date(at).getTime()) / 1000, locale) ?? day(at, { now }),
    words,
    dayKey,
    momentOf: (dayOf, timeOf) => {
      const target = Date.parse(`${dayOf}T${timeOf}:00Z`);
      let at = target;
      // The second step is for a clock change between the first guess and the day.
      for (let step = 0; step < 2; step += 1) at += target - wall(at, zone()).asUtc;
      return new Date(at);
    },
    in: (other) => createDates({ ...choice, timezone: other }),
  };
}
