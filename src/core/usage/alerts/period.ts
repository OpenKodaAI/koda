/** A runtime may compute the reset from a relative delay, so each report names another moment. */
export const SAME_PERIOD_MS = 60_000;

/**
 * Whether two reset times (ms, null = unknown) name the same period of a usage window (R4407). The
 * alerts and the window history of L04 use the same rule.
 */
export function samePeriod(a: number | null, b: number | null): boolean {
  if (a === null || b === null) return a === b;
  return Math.abs(a - b) <= SAME_PERIOD_MS;
}
