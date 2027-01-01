import { animate, motion, useMotionValue, useTransform } from 'motion/react';
import { useEffect } from 'react';
import { duration, ease } from '@/design-system/tokens';
import { i18n } from '@/shared/i18n';
import { cn } from '@/shared/lib/cn';
import { formatNumber } from '@/shared/lib/format';
import { useReducedMotion } from '@/shared/preferences';

export interface AnimatedNumberProps {
  value: number;
  /** Formats each frame; defaults to a rounded integer with locale grouping. */
  format?: (value: number) => string;
  className?: string;
}

const defaultFormat = (value: number) => formatNumber(Math.round(value), i18n.language);

/** Number that tweens to its new value (~260ms). Jumps instantly under reduced motion. */
export function AnimatedNumber({ value, format = defaultFormat, className }: AnimatedNumberProps) {
  const reduced = useReducedMotion();
  const motionValue = useMotionValue(value);
  const text = useTransform(motionValue, (latest) => format(latest));

  useEffect(() => {
    if (reduced) {
      motionValue.jump(value);
      return;
    }
    const controls = animate(motionValue, value, {
      duration: duration.slow + 0.02,
      ease: ease.out,
    });
    return () => controls.stop();
  }, [value, reduced, motionValue]);

  return <motion.span className={cn('tabular', className)}>{text}</motion.span>;
}
