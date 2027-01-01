import { useEffect, useState } from 'react';

/** The value once it stopped changing: a search does not ask the other service at every key. */
export function useSettled(value: string, wait = 300): string {
  const [settled, setSettled] = useState(value);
  useEffect(() => {
    const timer = window.setTimeout(() => setSettled(value), wait);
    return () => window.clearTimeout(timer);
  }, [value, wait]);
  return settled;
}
