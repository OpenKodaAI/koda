import { useEffect, useRef, useState } from 'react';
import { useReducedMotion } from '@/shared/preferences';
import { typingStep } from '../lib/reactions';

export interface TypedTextOptions {
  /** Quiet time after the last change before retyping starts, in ms. */
  delay?: number;
  /** Time between two reveals, in ms. */
  tick?: number;
  /** Upper bound on reveals, so long texts still type in about `tick × maxTicks` ms. */
  maxTicks?: number;
}

/**
 * Retypes `text` whenever it settles on a new value. The previous text stays until the user
 * pauses, then the new one is written in (≤ ~700ms). Instant under reduced motion.
 */
export function useTypedText(
  text: string,
  { delay = 450, tick = 24, maxTicks = 28 }: TypedTextOptions = {},
): { shown: string; typing: boolean } {
  const reduced = useReducedMotion();
  const [shown, setShown] = useState(text);
  const [typing, setTyping] = useState(false);
  const written = useRef(text);

  useEffect(() => {
    if (reduced || text === written.current) return;
    let interval: ReturnType<typeof setInterval> | undefined;
    const start = setTimeout(() => {
      const step = typingStep(text.length, maxTicks);
      let count = 0;
      setTyping(true);
      setShown('');
      interval = setInterval(() => {
        count = Math.min(text.length, count + step);
        setShown(text.slice(0, count));
        if (count >= text.length) {
          clearInterval(interval);
          written.current = text;
          setTyping(false);
        }
      }, tick);
    }, delay);
    return () => {
      clearTimeout(start);
      clearInterval(interval);
    };
  }, [text, reduced, delay, tick, maxTicks]);

  if (reduced) return { shown: text, typing: false };
  return { shown, typing };
}
