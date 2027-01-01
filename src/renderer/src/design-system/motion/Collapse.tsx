import { AnimatePresence, motion } from 'motion/react';
import type { ReactNode } from 'react';
import { collapse } from './presets';
import { useVariants } from './use-variants';

export interface CollapseProps {
  open: boolean;
  children?: ReactNode;
  className?: string;
}

/** Animates its content's height between 0 and auto. Content unmounts when closed. */
export function Collapse({ open, children, className }: CollapseProps) {
  const variants = useVariants(collapse);
  return (
    <AnimatePresence initial={false}>
      {open ? (
        <motion.div
          key="collapse"
          variants={variants}
          initial="hidden"
          animate="visible"
          exit="exit"
          style={{ overflow: 'hidden' }}
        >
          <div className={className}>{children}</div>
        </motion.div>
      ) : null}
    </AnimatePresence>
  );
}
