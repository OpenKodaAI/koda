import type { DesktopHost, SessionService } from '../../computer';
import type { Kernel } from './types';

/** The time that `computer.wasInjected` has in the bridge of L01. */
const TIMEOUT_MS = 2_000;
/** The last action of a session can be the click, and its answer arrives after the end. */
const AFTER_END_MS = 1_000;

/**
 * Whether a person at the screen made this click, asked before their answer counts (L23 §5.7).
 * Everything except a clear "not injected" of main is a no.
 */
export function clickCheck(
  k: Kernel,
  deps: { sessions: SessionService; host: DesktopHost | undefined },
): (clickAt: number | undefined) => Promise<boolean> {
  const acted = k.db.conn
    .prepare<[number], number>(
      `SELECT 1 FROM computer_sessions
        WHERE kind = 'desktop' AND action_count > 0 AND ended_at > ? LIMIT 1`,
    )
    .pluck();

  /** From the start of the driver, so not yet at the question that starts the session. */
  const controlled = () =>
    [...deps.sessions.machine.live.values()].some(({ desktop }) => desktop !== undefined) ||
    acted.get(k.clock.now() - AFTER_END_MS) !== undefined;

  return async (clickAt) => {
    const { host } = deps;
    if (!host || !controlled()) return true;
    if (clickAt === undefined) return false;
    let cancel: () => void = () => undefined;
    const late = new Promise<boolean>((resolve) => {
      cancel = k.clock.setTimer(TIMEOUT_MS, () => resolve(false));
    });
    const asked = host.call('computer.wasInjected', { at: clickAt }).then(
      ({ injected }) => injected === false,
      () => false,
    );
    try {
      return await Promise.race([asked, late]);
    } finally {
      cancel();
    }
  };
}
