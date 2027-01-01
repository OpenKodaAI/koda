import type { Clock } from '../../kernel';
import type { AutonomyState } from './state';

/**
 * The time by which a host ends what it was trusted with (L24b §5.33.8). Its clock is its own: it
 * can be set back, and it can be wrong for a moment. So the highest time that was seen since the
 * desktop was here counts, and goes on with the time that really passes, and a leap forward counts for good only once it has stood for a while.
 */

/** More than this between two looks is a leap. The host looks every hour. */
const LEAP_MS = 25 * 3_600_000;
/** How long a leap has to stand. */
export const STANDS_MS = 10 * 60_000;

export function createTime({ clock, state }: { clock: Clock; state: AutonomyState }) {
  let leapt: number | undefined;
  /** When the kept time was looked at, by the clock that nobody can set. */
  let lookedAt: number | undefined;

  /** The desktop knows the time, so what was seen before it came does not count. */
  function seen(): number {
    const desktopAt = state.lastDesktopAt() ?? 0;
    const kept = state.get('seen');
    if (kept?.desktopAt !== desktopAt) return desktopAt;
    const passed = lookedAt === undefined ? 0 : clock.monotonic() - lookedAt;
    return Math.max(kept.at + passed, desktopAt);
  }
  return {
    /** For what can be taken back: whether an automation may fire at this moment. */
    now: (): number => Math.max(clock.now(), seen()),
    /** For what cannot be taken back. `leapt`: the clock says more, and that has to stand first. */
    look(): { now: number; leapt: boolean } {
      const at = clock.now();
      const before = seen();
      if (before > 0 && at - before > LEAP_MS) {
        if (leapt === undefined || at < leapt || at - leapt > LEAP_MS) leapt = at;
        if (at - leapt < STANDS_MS) return { now: before, leapt: true };
      }
      leapt = undefined;
      const now = Math.max(at, before);
      state.set({ seen: { at: now, desktopAt: state.lastDesktopAt() ?? 0 } });
      lookedAt = clock.monotonic();
      return { now, leapt: false };
    },
  };
}
export type HostTime = ReturnType<typeof createTime>;
