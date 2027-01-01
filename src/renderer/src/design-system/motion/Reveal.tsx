import { motion, type Variants } from 'motion/react';
import { useMemo, type ReactNode } from 'react';
import { staggerLimit, staggerStep } from '@/design-system/tokens';
import { useReducedMotion } from '@/shared/preferences';
import { fadeUp, instant } from './presets';

export interface RevealProps {
  children?: ReactNode;
  /** Extra delay in seconds. */
  delay?: number;
  /** Position in a list: each item 18ms after the one before it, up to the eighth. */
  index?: number;
  className?: string;
}

/** Fades and rises its content once on mount. */
export function Reveal({ children, delay = 0, index = 0, className }: RevealProps) {
  const reduced = useReducedMotion();
  const wait = delay + Math.min(index, staggerLimit) * staggerStep;
  const variants = useMemo<Variants>(() => {
    if (reduced) return instant(fadeUp);
    const visible = fadeUp['visible'] as { transition?: object };
    return {
      ...fadeUp,
      visible: { ...visible, transition: { ...visible.transition, delay: wait } },
    };
  }, [reduced, wait]);

  return (
    <motion.div className={className} variants={variants} initial="hidden" animate="visible">
      {children}
    </motion.div>
  );
}
