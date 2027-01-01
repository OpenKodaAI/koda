import { nextDayBoundary, type CancelTimer, type Clock } from '../../kernel';
import { localDay } from './periods';

/**
 * The period rollover of L09 §5.13 (L06 row 29): at each local midnight of the workspace zone the
 * day budgets (and on the 1st the month budget) start a new period, so `budget.changed` is
 * emitted and `held(budget)` runs are re-evaluated. Timed on the injected clock.
 */

export function createRolloverTimer(
  clock: Clock,
  zone: () => string,
  onRollover: (monthChanged: boolean) => void,
) {
  let cancel: CancelTimer | undefined;
  let day: string | undefined;
  const arm = (): void => {
    cancel?.();
    const now = clock.now();
    const currentZone = zone();
    const before = day;
    day = localDay(now, currentZone);
    const at = nextDayBoundary(now, (t) => localDay(t, currentZone));
    // Advance the marker before notifying listeners: the same wake may cause another check.
    cancel = clock.setTimer(at - now, arm);
    if (before !== undefined && day !== before) onRollover(day.slice(0, 7) !== before.slice(0, 7));
  };
  return {
    start: arm,
    resume() {
      if (cancel) arm();
    },
    stop(): void {
      cancel?.();
      cancel = undefined;
    },
  };
}
