import { KodaError, type Clock } from '../../kernel';

/**
 * `test.crash` (L28 §3, §5.6; L06 AC 40), test builds only: the Core dies on purpose like a killed
 * process (no drain, no clean-shutdown mark), a short moment after the reply so the caller learns
 * the command was accepted. Only `core` exists at M3: the renderer is main's and the CLI runtime
 * driver arrives with L05's external runtimes, so those answer `rpc.invalid_input`.
 */

export const CRASH_DELAY_MS = 100;

export interface CrashDeps {
  clock: Clock;
  /** The process dies (`SIGKILL` on itself in a real Core). */
  kill(): void;
}

export function createCrash(deps: CrashDeps) {
  let armed = false;
  return {
    crash(target: 'core' | 'renderer' | 'driver'): { ok: true } {
      if (target !== 'core') {
        throw new KodaError('rpc.invalid_input', { detail: `test.crash: no ${target} at M3` });
      }
      if (!armed) {
        armed = true;
        deps.clock.setTimer(CRASH_DELAY_MS, () => deps.kill());
      }
      return { ok: true };
    },
  };
}
