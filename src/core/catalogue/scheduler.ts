import { isKodaError, type CancelTimer, type Clock, type Logger } from '../kernel';
import type { KernelMeta } from '../db';
import type { CatalogueSettings } from './ports';
import { failuresToday, utcDay } from './refresh';

/**
 * When the background refresh runs (L04 §5.3): 60 s after boot, then every
 * `catalogue.refreshHours`; after a failure, again in 1 h, at most 3 failed tries per UTC day (the
 * next try then waits for the next day or the regular interval, whichever is later). Not started
 * in safe mode (L01 §5.3). Uses the kernel clock, so tests move it with the fake clock.
 */

export const FIRST_REFRESH_DELAY_MS = 60_000;
export const RETRY_DELAY_MS = 60 * 60_000;
export const MAX_FAILURES_PER_DAY = 3;
const HOUR = 60 * 60_000;

export interface RefreshScheduler {
  start(): void;
  stop(): void;
}

export function createRefreshScheduler(deps: {
  clock: Clock;
  logger: Logger;
  meta: KernelMeta;
  settings: CatalogueSettings;
  refresh: () => Promise<unknown>;
  /** The time of the next try, for the status bar (L22 §2.1). */
  due?: (at: number) => void;
}): RefreshScheduler {
  const { clock, meta } = deps;
  let cancel: CancelTimer | undefined;
  let stopped = true;

  const regular = async () => (await deps.settings.refreshHours()) * HOUR;

  const untilNextDay = (now: number) =>
    Date.parse(`${utcDay(now)}T00:00:00.000Z`) + 24 * HOUR - now;

  const schedule = (ms: number) => {
    if (stopped) return;
    cancel?.();
    cancel = clock.setTimer(ms, () => void tick());
    deps.due?.(clock.now() + ms);
  };

  /** After the day's third failed try: the regular interval or the next UTC day, the later. */
  const capped = async (now: number) => Math.max(await regular(), untilNextDay(now));

  const nextDelay = async (): Promise<number> => {
    // The count lives in `kernel_meta`, so a restart after the third failure keeps the cap.
    const before = clock.now();
    if (failuresToday(meta, before) >= MAX_FAILURES_PER_DAY) return capped(before);
    try {
      await deps.refresh();
      return await regular();
    } catch {
      if (stopped) return RETRY_DELAY_MS;
      const now = clock.now();
      return failuresToday(meta, now) < MAX_FAILURES_PER_DAY ? RETRY_DELAY_MS : capped(now);
    }
  };

  const tick = async () => {
    // A tick that outlives `stop()` (the Core closing mid-refresh) schedules nothing and never
    // throws: there is no caller to receive the rejection.
    try {
      const delay = await nextDelay();
      schedule(delay);
    } catch (error) {
      if (!stopped) {
        deps.logger.warn('catalogue refresh schedule failed', {
          code: isKodaError(error) ? error.code : 'core.internal',
        });
        schedule(RETRY_DELAY_MS);
      }
    }
  };

  return {
    start() {
      if (!stopped) return;
      stopped = false;
      schedule(FIRST_REFRESH_DELAY_MS);
    },
    stop() {
      stopped = true;
      cancel?.();
      cancel = undefined;
    },
  };
}
