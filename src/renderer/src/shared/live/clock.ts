import { startupParam } from '@/shared/lib/platform';

/**
 * `?live=off` (e2e, screenshots) freezes everything that would otherwise drift while the app is
 * open: the agent activity simulator, the status bar's ticking cost/tokens and usage windows,
 * and relative times ("6m", "3h"), which are then measured against the moment the app started.
 */
export function liveUpdatesEnabled(): boolean {
  return startupParam('live') !== 'off';
}

const startedAt = Date.now();

/** Time the app started, in ms. Mock data is laid out relative to it. */
export function appStartedAt(): number {
  return startedAt;
}

/** The current time in ms; frozen at app start under `?live=off`. */
export function clockNow(): number {
  return liveUpdatesEnabled() ? Date.now() : startedAt;
}
