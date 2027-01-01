import type { TFunction } from 'i18next';
import type { CoreAutomationRun } from '@/services';

type Run = CoreAutomationRun;
const ended = (run: Run) => run.status === 'success' || run.status === 'failed';

/** Share of finished runs that succeeded (skipped and running runs don't count). */
export function successRate(runs: Run[]): number | undefined {
  const done = runs.filter(ended);
  if (done.length === 0) return undefined;
  return done.filter((run) => run.status === 'success').length / done.length;
}

/** Over the finished runs whose amount is known; undefined when there are none. */
export function average(
  runs: Run[],
  amount: (run: Run) => number | null | undefined,
): number | undefined {
  const known = runs
    .filter(ended)
    .map(amount)
    .filter((value) => typeof value === 'number');
  if (known.length === 0) return undefined;
  return known.reduce((sum, value) => sum + value, 0) / known.length;
}

export interface RunTotal {
  /** The sum of the known amounts, null when none is known. */
  value: number | null;
  /** Some amount is unknown, so the real total is larger. */
  partial: boolean;
}

export function runTotal(runs: Run[], amount: (run: Run) => number | null): RunTotal {
  const amounts = runs.filter(ended).map(amount);
  const known = amounts.filter((value) => value !== null);
  return {
    value:
      known.length === 0 && amounts.length > 0 ? null : known.reduce((sum, one) => sum + one, 0),
    partial: known.length < amounts.length,
  };
}

const WEEK = 7 * 24 * 3600 * 1000;

/** The runs of the last seven days. `complete`: the list reaches further back than that. */
export function lastWeek(
  runs: Run[],
  more: boolean,
  now: number,
): { runs: Run[]; complete: boolean } {
  const week = runs.filter((run) => now - Date.parse(run.startedAt) <= WEEK);
  return { runs: week, complete: !more || week.length < runs.length };
}

/** The newest `count` runs, oldest first — the order a sparkline reads. */
export function recentRuns(runs: Run[], count = 14): Run[] {
  return [...runs]
    .sort((a, b) => Date.parse(b.startedAt) - Date.parse(a.startedAt))
    .slice(0, count)
    .reverse();
}

export const isActive = (run: Run) => run.status === 'running' || run.status === 'queued';

/** Compact distance to a future time: "now", "25m", "19h", "3d". */
export function compactUntil(iso: string, now: number): string | null {
  const minutes = Math.round((Date.parse(iso) - now) / 60_000);
  if (minutes < 1) return null;
  if (minutes < 60) return `${minutes}m`;
  const hours = Math.round(minutes / 60);
  if (hours < 48) return `${hours}h`;
  return `${Math.round(hours / 24)}d`;
}

/** "in 19h" / "em 19h"; "now" when due. */
export function formatNextRun(iso: string, t: TFunction, now: number): string {
  const value = compactUntil(iso, now);
  return value ? t('automations:nextRun.in', { value }) : t('automations:nextRun.now');
}
