import type { Activity } from '@koda/contracts/host-bridge';
import type { PowerSaveBlocker } from 'electron';
import type { MainClock } from './crash-history';

const RELEASE_DELAY_MS = 30_000;

/** L01 §5.6. Core owns the activity policy. Main owns the native token across updates. */
export function createPowerBlocker(
  clock: MainClock,
  blocker: Pick<PowerSaveBlocker, 'start' | 'stop'>,
  log: (message: string) => void,
) {
  let token: number | undefined;
  let cancelRelease: (() => void) | undefined;

  function release() {
    cancelRelease?.();
    cancelRelease = undefined;
    if (token === undefined) return;
    try {
      blocker.stop(token);
      token = undefined;
    } catch {
      log('Could not release the app suspension blocker');
    }
  }

  return (activity: Activity | undefined) => {
    if (!activity) return release();
    if (!activity.keepAwake) {
      if (token !== undefined && !cancelRelease) {
        cancelRelease = clock.setTimer(RELEASE_DELAY_MS, release);
      }
      return;
    }
    cancelRelease?.();
    cancelRelease = undefined;
    if (token !== undefined) return;
    try {
      token = blocker.start('prevent-app-suspension');
    } catch {
      log('Could not prevent app suspension');
    }
  };
}
