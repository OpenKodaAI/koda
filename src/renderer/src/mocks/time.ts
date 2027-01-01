import type { ISODate } from '@/domain';

/** Timestamps relative to app start, so mock data always looks fresh. */
const base = Date.now();

export function ago(minutes: number): ISODate {
  return new Date(base - minutes * 60_000).toISOString();
}

export function fromNow(minutes: number): ISODate {
  return new Date(base + minutes * 60_000).toISOString();
}

export const HOUR = 60;
export const DAY = 24 * 60;
