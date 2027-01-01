import { toIso } from '../kernel';

const DAY_MS = 86_400_000;

/**
 * The end of a device that has none (L24 §4.3): the last moment that a date can name. Every time is
 * compared with it as with any other, so the earlier of two ends stays the earlier one.
 */
export const NO_END = 8_640_000_000_000_000;

/** When a device ends that may come back for so many days, or always with `null`. */
export const endAfter = (now: number, days: number | null): number =>
  days === null ? NO_END : now + days * DAY_MS;

/** What a person and an event read: the time, or null for a device without an end. */
export const shownEnd = (at: number): string | null => (at >= NO_END ? null : toIso(at));
