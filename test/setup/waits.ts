import { expect, vi } from 'vitest';
import { PATIENCE } from './patience';

type Waits = Pick<typeof vi, 'waitFor' | 'waitUntil'>;

/**
 * No wait is shorter than `least`. The time that a test names is the one of a desk machine, and a
 * runner that stands still for half a minute is not a fault of the code. A wait ends when its
 * condition holds, so only one that fails takes longer.
 */
export function patient(waits: Waits, polls: Pick<typeof expect, 'poll'>, least: number): void {
  const { waitFor, waitUntil } = waits;
  const { poll } = polls;
  const atLeast = (own = 0) => Math.max(own, least);
  const timed = (own: Parameters<Waits['waitFor']>[1]) =>
    typeof own === 'number' ? atLeast(own) : { ...own, timeout: atLeast(own?.timeout) };
  waits.waitFor = (callback, own) => waitFor(callback, timed(own));
  waits.waitUntil = (callback, own) => waitUntil(callback, timed(own));
  polls.poll = (callback, own) => poll(callback, { ...own, timeout: atLeast(own?.timeout) });
}

if (PATIENCE !== undefined) patient(vi, expect, PATIENCE);
