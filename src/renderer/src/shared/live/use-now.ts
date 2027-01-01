import { useEffect, useState } from 'react';
import { everyWhileVisible } from './visible';
import { clockNow, liveUpdatesEnabled } from './clock';

/**
 * The current time in ms, refreshed every `intervalMs` so relative times stay fresh.
 * It rests while the page is hidden and is right again when somebody looks (L27 B12).
 * Under `?live=off` it never ticks (and starts from the frozen app-start time).
 */
export function useNow(intervalMs = 30_000): number {
  const [now, setNow] = useState(clockNow);
  useEffect(() => {
    if (!liveUpdatesEnabled()) return;
    return everyWhileVisible(intervalMs, () => setNow(Date.now()));
  }, [intervalMs]);
  return now;
}
