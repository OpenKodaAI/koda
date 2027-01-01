import { refuse } from './refuse';

/** Wall-clock time of an IANA zone, as `core/work/automations/zone.ts` reads it (L18 §5.1, §5.3). */

const DAY = 24 * 3_600_000;

export interface Zone {
  wall(at: number): number;
  /** The first instant that shows `wall`, or the first after a gap that leaves it out. */
  instant(wall: number): number;
}

export function zoneOf(name: string): Zone {
  let format: Intl.DateTimeFormat;
  try {
    // A bare offset is accepted by `Intl` and is not a zone.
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
    refuse('automation.invalid_tz', { tz: name.slice(0, 64) });
  }
  const wall = (at: number): number => {
    const part: Partial<Record<Intl.DateTimeFormatPartTypes, number>> = {};
    for (const { type, value } of format.formatToParts(at)) part[type] = Number(value);
    const { year = 0, month = 1, day = 1, hour = 0, minute = 0, second = 0 } = part;
    return Date.UTC(year, month - 1, day, hour, minute, second);
  };
  const offset = (at: number) => wall(at) - Math.floor(at / 1000) * 1000;
  return {
    wall,
    instant(target) {
      const before = offset(target - DAY);
      const shown = [target - before, target - offset(target + DAY)].filter(
        (at) => wall(at) === target,
      );
      if (shown.length > 0) return Math.min(...shown);
      let low = target - DAY;
      let high = target + DAY;
      while (high - low > 1000) {
        const middle = Math.floor((low + high) / 2000) * 1000;
        if (offset(middle) === before) low = middle;
        else high = middle;
      }
      return high;
    },
  };
}
