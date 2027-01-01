import { motion, type Variants } from 'motion/react';
import { Presence, useVariants } from '@/design-system/motion';
import { duration, ease } from '@/design-system/tokens';

export interface TickNumberProps {
  value: number;
}

const tick: Variants = {
  hidden: { opacity: 0, y: 6 },
  visible: { opacity: 1, y: 0, transition: { duration: duration.base, ease: ease.out } },
  exit: { opacity: 0, y: -6, transition: { duration: duration.fast, ease: ease.out } },
};

/** A small count that ticks up (or down) when it changes. */
export function TickNumber({ value }: TickNumberProps) {
  const variants = useVariants(tick);
  return (
    <span className="relative inline-flex overflow-hidden tabular">
      <Presence mode="popLayout">
        <motion.span
          key={value}
          variants={variants}
          initial="hidden"
          animate="visible"
          exit="exit"
          className="inline-block"
        >
          {value}
        </motion.span>
      </Presence>
    </span>
  );
}
