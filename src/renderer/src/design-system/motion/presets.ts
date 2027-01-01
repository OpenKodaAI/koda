import type { Transition, Variants } from 'motion/react';
import { duration, ease, spring, staggerStep } from '@/design-system/tokens';

/**
 * Variant presets for motion/react. Every preset uses the keys
 * `hidden` (initial), `visible` (animate) and `exit`.
 * Enter = fade + a spring (see `spring` in tokens); exit = fade only, faster.
 */
const enter: Transition = { duration: duration.base, ease: ease.out };
const leave: Transition = { duration: duration.fast, ease: ease.out };

export const fade: Variants = {
  hidden: { opacity: 0 },
  visible: { opacity: 1, transition: enter },
  exit: { opacity: 0, transition: leave },
};

export const fadeUp: Variants = {
  hidden: { opacity: 0, y: 6 },
  visible: { opacity: 1, y: 0, transition: spring.route },
  exit: { opacity: 0, transition: leave },
};

export const scaleIn: Variants = {
  hidden: { opacity: 0, scale: 0.94 },
  visible: { opacity: 1, scale: 1, transition: spring.control },
  exit: { opacity: 0, scale: 0.98, transition: leave },
};

export type SlideSide = 'left' | 'right' | 'top' | 'bottom';

/** Panels and drawers entering from an edge. */
export function slideIn(side: SlideSide, distance = 16): Variants {
  const offset = side === 'left' || side === 'top' ? -distance : distance;
  const at = (value: number) => (side === 'left' || side === 'right' ? { x: value } : { y: value });
  return {
    hidden: { opacity: 0, ...at(offset) },
    visible: { opacity: 1, ...at(0), transition: spring.page },
    exit: {
      opacity: 0,
      ...at(offset / 2),
      transition: spring.close,
    },
  };
}

/** Height auto ↔ 0, for disclosures. */
export const collapse: Variants = {
  hidden: { height: 0, opacity: 0 },
  visible: {
    height: 'auto',
    opacity: 1,
    transition: {
      height: spring.control,
      opacity: { duration: duration.base, delay: 0.04 },
    },
  },
  exit: {
    height: 0,
    opacity: 0,
    transition: {
      height: spring.control,
      opacity: { duration: duration.fast },
    },
  },
};

/** One row of a staggered list. Pair with `stagger()` on the parent. */
export const listItem: Variants = {
  hidden: { opacity: 0, y: 6 },
  visible: { opacity: 1, y: 0, transition: spring.route },
  exit: { opacity: 0, transition: leave },
};

/** Parent variants that bring the children in 18ms after one another. */
export function stagger({
  step = staggerStep,
  delay = 0,
}: { step?: number; delay?: number } = {}): Variants {
  return {
    hidden: {},
    visible: { transition: { staggerChildren: step, delayChildren: delay } },
    exit: {},
  };
}

/** Same variants with every transition made instant (for reduced motion). */
export function instant(variants: Variants): Variants {
  const out: Variants = {};
  for (const [key, value] of Object.entries(variants)) {
    out[key] =
      typeof value === 'function'
        ? value
        : { ...value, transition: { duration: 0, staggerChildren: 0, delayChildren: 0 } };
  }
  return out;
}
