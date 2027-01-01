import type { Clock } from '../../kernel';
import type { CoreSession } from '../link/ports';

/** How long the same question waits on a link before it is asked again (L24b §4.8, R5435). */
const REST_MS = 60_000;

/**
 * What a host left open is not asked again at once, because its answer is written to the tables
 * whose changes start the next call. Another wish of the person is another question, and goes at
 * once. `left` names what was open. Without it the pass did not come to an end, and all of it waits.
 */
export function createRest(clock: Clock, again: (hostId: string) => void) {
  const links = new WeakMap<CoreSession, { until: number; left: string | null }>();
  const timers = new Map<string, () => void>();

  /** One look when the time is over, however often it was asked for. */
  function later({ hostId }: CoreSession, until: number): void {
    if (timers.has(hostId)) return;
    const wait = Math.max(0, until - clock.now());
    timers.set(
      hostId,
      clock.setTimer(wait, () => {
        timers.delete(hostId);
        again(hostId);
      }),
    );
  }

  return {
    after(session: CoreSession, left: string | null): void {
      const until = clock.now() + REST_MS;
      links.set(session, { until, left });
      if (left === null) later(session, until);
    },
    /** True: not now. It is looked at again when the time is over. */
    holds(session: CoreSession, owed: string): boolean {
      const one = links.get(session);
      if (!one || clock.now() >= one.until) return false;
      if (one.left !== null && (one.left !== owed || owed === '')) return false;
      later(session, one.until);
      return true;
    },
    /** The host told something new by itself. */
    wake(session: CoreSession): void {
      if (links.get(session)?.left !== null) links.delete(session);
    },
    stop(): void {
      for (const cancel of timers.values()) cancel();
      timers.clear();
    },
  };
}
