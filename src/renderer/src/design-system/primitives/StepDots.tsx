import { motion } from 'motion/react';
import { spring } from '@/design-system/tokens';
import { cn } from '@/shared/lib/cn';
import { useReducedMotion } from '@/shared/preferences';

export interface StepDotsProps {
  count: number;
  /** Index of the current step, from 0. */
  current: number;
  /** Accessible text, e.g. "Step 2 of 4". */
  label: string;
  className?: string;
}

/** Where a short sequence is: one bar among dots. */
export function StepDots({ count, current, label, className }: StepDotsProps) {
  const reduced = useReducedMotion();
  return (
    <div role="img" aria-label={label} className={cn('flex items-center gap-1.5', className)}>
      {Array.from({ length: count }, (_, step) => (
        <motion.span
          key={step}
          initial={false}
          animate={{ width: step === current ? 18 : 4, opacity: step === current ? 1 : 0.3 }}
          transition={reduced ? { duration: 0 } : spring.page}
          className="h-1 rounded-full bg-fg"
        />
      ))}
    </div>
  );
}
