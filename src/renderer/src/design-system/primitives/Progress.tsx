import { motion } from 'motion/react';
import { cn } from '@/shared/lib/cn';
import { useReducedMotion } from '@/shared/preferences';

export interface ProgressProps {
  /** Ratio 0..1. Omit for an indeterminate bar. */
  value?: number;
  tone?: 'accent' | 'success' | 'warning' | 'danger' | 'info';
  size?: 'sm' | 'md';
  'aria-label'?: string;
  className?: string;
}

const fills = {
  accent: 'bg-accent',
  success: 'bg-success-mark',
  warning: 'bg-warning-mark',
  danger: 'bg-danger-mark',
  info: 'bg-info',
} as const;

/** Task progress bar, determinate or indeterminate. */
export function Progress({
  value,
  tone = 'accent',
  size = 'sm',
  'aria-label': ariaLabel,
  className,
}: ProgressProps) {
  const reduced = useReducedMotion();
  const indeterminate = value === undefined;
  const ratio = indeterminate ? 0 : Math.min(1, Math.max(0, value));

  return (
    <div
      role="progressbar"
      aria-label={ariaLabel}
      aria-valuemin={0}
      aria-valuemax={100}
      aria-valuenow={indeterminate ? undefined : Math.round(ratio * 100)}
      className={cn(
        'relative w-full overflow-hidden rounded-full bg-active',
        size === 'sm' ? 'h-1' : 'h-1.5',
        className,
      )}
    >
      {indeterminate ? (
        <motion.div
          className={cn('absolute inset-y-0 w-2/5 rounded-full', fills[tone])}
          initial={{ left: '-40%' }}
          animate={reduced ? { left: '30%', opacity: 0.6 } : { left: '100%' }}
          transition={
            reduced ? { duration: 0 } : { duration: 1.2, ease: 'easeInOut', repeat: Infinity }
          }
        />
      ) : (
        <div
          className={cn(
            'h-full rounded-full transition-[width] duration-(--duration-slow) ease-out',
            fills[tone],
          )}
          style={{ width: `${ratio * 100}%` }}
        />
      )}
    </div>
  );
}
