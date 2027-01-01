import { useEffect, useState } from 'react';
import { everyWhileVisible, liveUpdatesEnabled } from '@/shared/live';

/**
 * Seconds counting up from `start` once per second while `running` (frozen under `?live=off`).
 * `start` is what the Core said last: each new step says it again, and the count goes on from there.
 */
export function useElapsed(start: number, running: boolean): number {
  const [passed, setPassed] = useState({ since: start, seconds: 0 });
  useEffect(() => {
    if (!running || !liveUpdatesEnabled()) return;
    const began = Date.now();
    return everyWhileVisible(1_000, () =>
      setPassed({ since: start, seconds: Math.floor((Date.now() - began) / 1_000) }),
    );
  }, [running, start]);
  return start + (running && passed.since === start ? passed.seconds : 0);
}
