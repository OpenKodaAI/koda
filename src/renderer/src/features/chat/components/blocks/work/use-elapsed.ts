import { useEffect, useState } from 'react';
import { everyWhileVisible, liveUpdatesEnabled } from '@/shared/live';

/** Seconds counting up from `start` once per second while `running` (frozen under `?live=off`). */
export function useElapsed(start: number, running: boolean): number {
  const [extra, setExtra] = useState(0);
  useEffect(() => {
    if (!running || !liveUpdatesEnabled()) return;
    const began = Date.now();
    return everyWhileVisible(1_000, () => setExtra(Math.floor((Date.now() - began) / 1_000)));
  }, [running]);
  return start + (running ? extra : 0);
}
