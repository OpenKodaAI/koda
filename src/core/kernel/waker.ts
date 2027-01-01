import type { Clock } from './clock';

export type WakeReason<E extends string> = E | 'timeout' | 'abort';

/**
 * The one waker of the Core's stream generators (`feed.changes`, `sessions.events`): lets a
 * generator sleep until one of its event sources fires, a timer passes, or its signal aborts,
 * without losing an event that fired while it was busy (each kind is remembered once until the
 * next `wait`). Timers come from the injected clock (fake in tests).
 */
export class Waker<E extends string> {
  private readonly flagged = new Set<E>();
  private wake: ((reason: WakeReason<E>) => void) | undefined;

  constructor(private readonly clock: Clock) {}

  notify(kind: E): void {
    const wake = this.wake;
    if (wake) wake(kind);
    else this.flagged.add(kind);
  }

  /** Waits for an event (any kind remembered since the last wait first), `ms` (null = no timer), or abort. */
  wait(ms: number | null, signal: AbortSignal): Promise<WakeReason<E>> {
    if (signal.aborted) return Promise.resolve('abort');
    const first = this.flagged.values().next();
    if (!first.done) {
      this.flagged.delete(first.value);
      return Promise.resolve(first.value);
    }
    return new Promise((resolve) => {
      let cancelTimer = (): void => undefined;
      const done = (reason: WakeReason<E>): void => {
        this.wake = undefined;
        cancelTimer();
        signal.removeEventListener('abort', onAbort);
        resolve(reason);
      };
      const onAbort = (): void => done('abort');
      signal.addEventListener('abort', onAbort, { once: true });
      if (ms !== null) cancelTimer = this.clock.setTimer(Math.max(0, ms), () => done('timeout'));
      this.wake = done;
    });
  }

  /** Sleeps `ms` regardless of events (they stay remembered); false when aborted first. */
  sleep(ms: number, signal: AbortSignal): Promise<boolean> {
    if (signal.aborted) return Promise.resolve(false);
    return new Promise((resolve) => {
      const onAbort = (): void => {
        cancel();
        resolve(false);
      };
      const cancel = this.clock.setTimer(ms, () => {
        signal.removeEventListener('abort', onAbort);
        resolve(true);
      });
      signal.addEventListener('abort', onAbort, { once: true });
    });
  }
}
