import { useCallback, useEffect, useRef } from 'react';

/**
 * "Run later, cancelled on unmount". `later(fn, ms)` schedules `fn` and returns a
 * function that cancels just that call; `clear()` cancels every pending call.
 * Everything still pending is cancelled when the component unmounts.
 */
export function useTimeouts(): {
  later: (fn: () => void, ms: number) => () => void;
  clear: () => void;
} {
  const pending = useRef(new Set<ReturnType<typeof setTimeout>>());

  const clear = useCallback(() => {
    for (const id of pending.current) clearTimeout(id);
    pending.current.clear();
  }, []);

  const later = useCallback((fn: () => void, ms: number) => {
    const id = setTimeout(() => {
      pending.current.delete(id);
      fn();
    }, ms);
    pending.current.add(id);
    return () => {
      clearTimeout(id);
      pending.current.delete(id);
    };
  }, []);

  useEffect(() => clear, [clear]);

  return { later, clear };
}
