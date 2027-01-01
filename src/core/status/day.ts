import type { CancelTimer, Clock, Logger } from '../kernel';
import type { TodayUsageSource } from './ports';

/**
 * The next local midnight while somebody watches (L22 §5.7). It is compared with the wall clock,
 * because the timer of a computer that slept can still be waiting when the day is over.
 */
export function createDayRollover(deps: {
  clock: Clock;
  logger: Logger;
  today: Pick<TodayUsageSource, 'dayEndsAt'>;
  onDayChanged?: (() => void) | undefined;
  /** The day changed on the timer or when the computer woke. */
  wake(): void;
}) {
  const { clock } = deps;
  let timer: CancelTimer | undefined;
  let end: number | undefined;

  function arm(): boolean {
    const now = clock.now();
    const changed = end !== undefined && end <= now;
    timer?.();
    end = deps.today.dayEndsAt?.();
    timer = end === undefined ? undefined : clock.setTimer(Math.max(1, end - now), check);
    if (!changed) return false;
    try {
      deps.onDayChanged?.();
    } catch (error) {
      deps.logger.warn('day change not published', { error });
    }
    return true;
  }

  function check(): void {
    if (arm()) deps.wake();
  }

  return {
    start: () => void arm(),
    check,
    /** For a caller that already works on the change: whether the day is over. */
    roll: () => (end !== undefined && clock.now() >= end ? arm() : false),
    stop() {
      timer?.();
      timer = undefined;
      end = undefined;
    },
  };
}
