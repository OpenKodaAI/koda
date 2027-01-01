import { inBackground, type CancelTimer, type Clock, type Logger } from '../../kernel';
import type { LinkState } from './state';

/**
 * The offline limit (L24b §5.26). A host that no desktop has reached for too long stops its runs by
 * itself. They go on when the person says so at the desktop, never because the link is back.
 */

/** A timer cannot wait longer than 24 days. */
const LONGEST_WAIT_MS = 86_400_000;
const AGAIN_MS = 60_000;

export function createOfflineLimit(deps: {
  clock: Clock;
  state: LinkState;
  linked(): boolean;
  /** Pauses every run that has not ended, and gives their names. */
  pause(): string[];
  logger?: Pick<Logger, 'warn'>;
}) {
  const { clock, state } = deps;
  let cancel: CancelTimer = () => undefined;
  let stopped = false;

  /** Looks when the Core starts and when the link ends. */
  function watch(): void {
    cancel();
    if (stopped || deps.linked()) return;
    const limit = state.get('maxOfflineMs');
    const last = state.get('lastLinkedAt');
    // Before the first `hello` there is neither a run nor a limit.
    if (limit === undefined || last === undefined) return;
    const left = last + limit - clock.now();
    if (left > 0) {
      cancel = clock.setTimer(Math.min(left, LONGEST_WAIT_MS), again);
      return;
    }
    const paused = deps.pause();
    if (paused.length) state.pausedOffline(paused);
  }

  /** The runs have to stop, so a limit that could not be stored is looked at again. */
  function again(): void {
    if (!inBackground(deps.logger, 'the offline limit', watch))
      cancel = clock.setTimer(AGAIN_MS, again);
  }

  return {
    watch,
    stop(): void {
      stopped = true;
      cancel();
    },
  };
}
export type OfflineLimit = ReturnType<typeof createOfflineLimit>;
