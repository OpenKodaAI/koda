import { motion } from 'motion/react';
import { useReducedMotion } from '@/shared/preferences';

/** Green check that pops in and draws its stroke. */
export function SuccessCheck() {
  const reduced = useReducedMotion();
  return (
    <motion.span
      className="flex size-12 items-center justify-center rounded-full border border-success-line bg-success-soft text-success"
      initial={reduced ? false : { scale: 0.6, opacity: 0 }}
      animate={{ scale: 1, opacity: 1 }}
      transition={{ duration: 0.24, ease: [0.34, 1.56, 0.64, 1] }}
      aria-hidden
    >
      <svg viewBox="0 0 24 24" className="size-6" fill="none" stroke="currentColor" strokeWidth={2}>
        <motion.path
          d="M5 12.5l4.5 4.5L19 7.5"
          strokeLinecap="round"
          strokeLinejoin="round"
          initial={reduced ? false : { pathLength: 0 }}
          animate={{ pathLength: 1 }}
          transition={{ duration: 0.24, delay: reduced ? 0 : 0.12, ease: [0.23, 1, 0.32, 1] }}
        />
      </svg>
    </motion.span>
  );
}
