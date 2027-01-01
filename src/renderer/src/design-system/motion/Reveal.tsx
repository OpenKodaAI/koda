import { motion, type Variants } from 'motion/react';
import { useMemo, type ReactNode } from 'react';
import { useReducedMotion } from '@/shared/preferences';
import { fadeUp, instant } from './presets';

export interface RevealProps {
  children?: ReactNode;
  /** Extra delay in seconds. */
  delay?: number;
  /** Position in a list: staggers 25ms per item, capped at 8 items. */
  index?: number;
  className?: string;
}

/** Fades and rises its content once on mount. */
export function Reveal({ children, delay = 0, index = 0, className }: RevealProps) {
  const reduced = useReducedMotion();
  const wait = delay + Math.min(index, 8) * 0.025;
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
