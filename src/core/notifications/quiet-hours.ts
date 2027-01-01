import type { QuietHours } from './ports';

const formats = new Map<string, Intl.DateTimeFormat>();

function wallTime(at: number, zone: string): string {
  let format = formats.get(zone);
  if (!format) {
    format = new Intl.DateTimeFormat('en-GB', {
      timeZone: zone,
      numberingSystem: 'latn',
      hourCycle: 'h23',
      hour: '2-digit',
      minute: '2-digit',
    });
    formats.set(zone, format);
  }
  return format.format(at);
}

/**
 * Do not disturb (L25 §5.8) compares what the clock on the wall shows. So a clock change needs no
 * rule of its own: an end time that a change skips is over at the first instant after it, and an
 * hour that comes twice is quiet, or not, both times.
 */
export function isQuiet(hours: QuietHours, at: number, zone: string): boolean {
  if (!hours.enabled) return false;
  const { from, to } = hours;
  if (from === to) return true;
  const time = wallTime(at, zone);
  return from < to ? time >= from && time < to : time >= from || time < to;
}
