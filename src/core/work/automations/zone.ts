import { KodaError } from '../../kernel';

/**
 * Wall-clock time of an IANA zone over `Intl.DateTimeFormat` (L18 §5.1, §5.3, ADR 0188). A wall
 * time is held as the UTC milliseconds that a clock in UTC would show for it.
 */

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;

export interface Zone {
  /** The wall time shown at `at`. */
  wall(at: number): number;
  /**
   * The first instant that shows `wall`. A time that a clock change leaves out gives the first
   * instant after the change; a time that comes twice gives the first of the two.
   */
  instant(wall: number): number;
}

const zones = new Map<string, Zone>();

function createZone(name: string): Zone {
  let format: Intl.DateTimeFormat;
  try {
    // A bare offset is accepted by `Intl` and is not a zone: it would never follow a clock change.
    if (!/^[A-Za-z]/.test(name)) throw new RangeError(name);
    format = new Intl.DateTimeFormat('en-US', {
      timeZone: name,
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
  } catch {
    throw new KodaError('automation.invalid_tz', { params: { tz: name.slice(0, 64) } });
  }

  const wall = (at: number): number => {
    const part: Partial<Record<Intl.DateTimeFormatPartTypes, number>> = {};
    for (const { type, value } of format.formatToParts(at)) part[type] = Number(value);
    const { year = 0, month = 1, day = 1, hour = 0, minute = 0, second = 0 } = part;
    return Date.UTC(year, month - 1, day, hour, minute, second);
  };
  const offset = (at: number) => wall(at) - Math.floor(at / 1000) * 1000;

  /** The first instant in `(from, to]` whose offset is not the one at `from`. */
  const change = (from: number, to: number): number => {
    const before = offset(from);
    let low = from;
    let high = to;
    while (high - low > 1000) {
      const middle = Math.floor((low + high) / 2000) * 1000;
      if (offset(middle) === before) low = middle;
      else high = middle;
    }
    return high;
  };

  return {
    wall,
    instant(target) {
      const before = offset(target - DAY);
      const after = offset(target + DAY);
      const shown = [target - before, target - after].filter((at) => wall(at) === target);
      if (shown.length > 0) return Math.min(...shown);
      return change(target - DAY, target + DAY);
    },
  };
}

/** Throws `automation.invalid_tz` for a name that `Intl` does not know. */
export function zoneOf(name: string): Zone {
  const known = zones.get(name);
  if (known) return known;
  const zone = createZone(name);
  zones.set(name, zone);
  return zone;
}
