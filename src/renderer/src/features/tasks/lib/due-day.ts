import type { Dates } from '@/shared/lib/dates';

/**
 * A due date is a day. The Core stores a moment of it, 00:00 for an issue that was imported, and
 * reads the day in the zone of the setting `timezone` (L17 §5.10.3), so the screens do as well.
 */

const DAY_MS = 86_400_000;

/** The moment that a picked day is stored as: the evening of it. */
export const eveningOf = (dates: Dates, day: string): string =>
  dates.momentOf(day, '18:00').toISOString();

/** Whole days from `from` to `to`, both `YYYY-MM-DD`. */
export const daysBetween = (from: string, to: string): number =>
  Math.round((Date.parse(to) - Date.parse(from)) / DAY_MS);
