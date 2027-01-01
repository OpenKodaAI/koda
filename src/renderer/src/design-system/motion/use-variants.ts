import { useMemo } from 'react';
import type { Variants } from 'motion/react';
import { useReducedMotion } from '@/shared/preferences';
import { instant } from './presets';

/** Returns the variants, or an instant version of them under reduced motion. */
export function useVariants(variants: Variants): Variants {
  const reduced = useReducedMotion();
  return useMemo(() => (reduced ? instant(variants) : variants), [reduced, variants]);
}
