import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { clockNow, everyWhileVisible, isHidden, liveUpdatesEnabled } from '@/shared/live';

/** The bar changes at most this often (L27 B21). */
const PACE_MS = 1_000;
/** The bar prints minutes, so its clock needs no seconds. */
const CLOCK_MS = 5_000;

/**
 * A value and the time that are drawn together. The Core sends up to four patches a second and the
 * clock goes on beside them: what comes within a second of the last change waits, and is one change.
 */
export function useBarPace<T>(): {
  value: T | undefined;
  now: number;
  update: (change: (before: T | undefined) => T | undefined) => void;
} {
  const [shown, setShown] = useState<{ value: T | undefined; now: number }>(() => ({
    value: undefined,
    now: clockNow(),
  }));
  const newest = useRef<T | undefined>(undefined);
  const waits = useRef(false);
  /** Runs for a second after each change. No clock is read: somebody can set one back. */
  const timer = useRef<number | undefined>(undefined);

  const show = useCallback(() => {
    waits.current = false;
    setShown({ value: newest.current, now: clockNow() });
  }, []);
  const rest = useCallback(() => {
    window.clearTimeout(timer.current);
    timer.current = window.setTimeout(function over() {
      timer.current = undefined;
      if (!waits.current) return;
      show();
      timer.current = window.setTimeout(over, PACE_MS);
    }, PACE_MS);
  }, [show]);

  const update = useCallback(
    (change: (before: T | undefined) => T | undefined) => {
      newest.current = change(newest.current);
      // The clock starts again when somebody sees the bar, and shows what came meanwhile.
      if (timer.current !== undefined) waits.current = true;
      else if (!isHidden()) {
        show();
        rest();
      }
    },
    [show, rest],
  );

  // The second begins when the change is there, not when it was asked for (R5680).
  useLayoutEffect(() => {
    if (timer.current !== undefined) rest();
  }, [shown, rest]);

  useEffect(() => {
    if (!liveUpdatesEnabled()) return;
    return everyWhileVisible(CLOCK_MS, () => update((value) => value));
  }, [update]);
  useEffect(
    () => () => {
      window.clearTimeout(timer.current);
      timer.current = undefined;
    },
    [],
  );
  return { ...shown, update };
}
