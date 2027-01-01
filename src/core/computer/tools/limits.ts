import type { Clock } from '../../kernel';
import { KodaError } from '../../kernel';
import { pageFailed } from '../browser/errors';

/** The library's own limit for one step of an action, in real time. */
export const STEP_MS = 5_000;
/** One action of a page with everything around it. */
export const ACTION_MS = 30_000;
export const NAVIGATION_MS = 30_000;
export const SNAPSHOT_MS = 10_000;
/** A download may take as long as other transfers of a tool (L08 §5.6). */
export const DOWNLOAD_MS = 300_000;

/**
 * The limit of the pipeline. A call can also wait for a free browser, for the installation, for the
 * start of a desktop session or for the person, and each of these ends by itself or by Stop. The
 * work on the page has the limits above.
 */
export const CALL_TIMEOUT = { defaultMs: 25 * 3_600_000, maxMs: 25 * 3_600_000 } as const;

/** A short wait between two looks at a page. */
export const pause = (clock: Clock, ms: number): Promise<void> =>
  new Promise((resolve) => void clock.setTimer(ms, resolve));

/** Ends the wait for `work` after `ms`, or at once with one of the signals. */
export async function within<T>(
  clock: Clock,
  ms: number,
  signals: readonly AbortSignal[],
  work: () => Promise<T>,
): Promise<T> {
  const ends: (() => void)[] = [];
  const stop = new Promise<never>((_resolve, reject) => {
    ends.push(clock.setTimer(ms, () => reject(pageFailed('timeout'))));
    for (const signal of signals) {
      const abort = () => reject(new KodaError('rpc.cancelled'));
      if (signal.aborted) abort();
      signal.addEventListener('abort', abort, { once: true });
      ends.push(() => signal.removeEventListener('abort', abort));
    }
  });
  stop.catch(() => undefined);
  try {
    if (signals.some(({ aborted }) => aborted)) return await stop;
    const running = work();
    running.catch(() => undefined);
    return await Promise.race([running, stop]);
  } finally {
    for (const end of ends) end();
  }
}
