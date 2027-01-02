import { vi } from 'vitest';
import { PATIENCE } from './patience';

/** Vitest has a setting for `expect.poll`, and none for these two. */
type Waits = Pick<typeof vi, 'waitFor' | 'waitUntil'>;

/** A wait that names no time of its own gets `timeout`. */
export function patient(waits: Waits, timeout: number): void {
  const { waitFor, waitUntil } = waits;
  const timed = (own: Parameters<Waits['waitFor']>[1]) =>
    typeof own === 'number' ? own : { timeout, ...own };
  waits.waitFor = (callback, own) => waitFor(callback, timed(own));
  waits.waitUntil = (callback, own) => waitUntil(callback, timed(own));
}

if (PATIENCE !== undefined) patient(vi, PATIENCE);
