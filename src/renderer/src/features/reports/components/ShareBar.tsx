import { motion } from 'motion/react';
import { duration, ease } from '@/design-system/tokens';
import { cn } from '@/shared/lib/cn';
import { useReducedMotion } from '@/shared/preferences';

export interface ShareBarProps {
  /** 0–1. */
  value: number;
  /** Any CSS color; defaults to the muted foreground. */
  color?: string;
  className?: string;
}

/** Thin horizontal bar showing a share of the whole; grows in on mount. */
export function ShareBar({ value, color, className }: ShareBarProps) {
  const reduced = useReducedMotion();
  const width = `${Math.max(0, Math.min(1, value)) * 100}%`;
  return (
    <div
      aria-hidden
      className={cn('h-1.5 w-full overflow-hidden rounded-full bg-active', className)}
    >
      <motion.div
        className={cn('h-full rounded-full', !color && 'bg-fg-muted')}
        style={{ background: color }}
        initial={reduced ? false : { width: 0 }}
        animate={{ width }}
        transition={{ duration: reduced ? 0 : duration.slow, ease: ease.out }}
      />
    </div>
  );
}
