import type { MainClock } from './crash-history';

/** Electron has no event for the network, so main asks while somebody can see the answer. */
export const ONLINE_POLL_MS = 5_000;

/**
 * Tells the Core when the computer goes offline or comes back (L01 §3.5, `network.changed`). A Core
 * that just started gets the state with its first `os.appMetrics`.
 */
export function createOnlineWatch(deps: {
  clock: MainClock;
  online(): boolean;
  /** A window that somebody can see. */
  visible(): boolean;
  post(online: boolean): void;
}) {
  let last: boolean | undefined;
  let cancel: (() => void) | undefined;

  function check(): void {
    cancel?.();
    cancel = undefined;
    const online = deps.online();
    if (online !== last) deps.post(online);
    last = online;
    if (deps.visible()) cancel = deps.clock.setTimer(ONLINE_POLL_MS, check);
  }

  return {
    /** A window opened or showed, or the computer woke. */
    check,
  };
}
