import { useAnimate } from 'motion/react';
import { useEffect, useRef } from 'react';
import { duration, ease } from '@/design-system/tokens';
import { useReducedMotion } from '@/shared/preferences';

/**
 * Softens result changes while typing: each new query dips the result list to 55% opacity and
 * brings it back over 120ms, so rows that swap places read as a cross-fade instead of a jump.
 * Rows that are new also run their own fade-in. Skipped on first render and with reduced motion.
 */
export function useResultsCrossfade<T extends HTMLElement>(...deps: unknown[]) {
  const [scope, animate] = useAnimate<T>();
  const reduced = useReducedMotion();
  const first = useRef(true);
  const key = JSON.stringify(deps);

  useEffect(() => {
    if (first.current) {
      first.current = false;
      return;
    }
    if (reduced || !scope.current) return;
    void animate(
      scope.current,
      { opacity: [0.55, 1] },
      { duration: duration.fast, ease: ease.out },
    );
  }, [key, reduced, animate, scope]);

  return scope;
}
