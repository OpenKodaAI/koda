import { decodeTime, monotonicFactory } from 'ulid';
import type { Id, IdPrefix } from '@koda/contracts/ids';
import type { Clock } from './clock';

/** Creates ids (L00 §4.1). Time comes from the injected clock; randomness from `random`. */
export interface IdGenerator {
  /** A bare ULID (e.g. `instance.id`). */
  ulid(): string;
  /** `<prefix>_<ULID>`. */
  next<P extends IdPrefix>(prefix: P): Id<P>;
}

/** Returns a float in [0, 1). */
export type RandomSource = () => number;

export function createIdGenerator(clock: Clock, random?: RandomSource): IdGenerator {
  const factory = monotonicFactory(random);
  const ulid = () => factory(clock.now());
  return {
    ulid,
    next: (prefix) => `${prefix}_${ulid()}` as const,
  };
}

/** When an id was made (UTC ms), or null for text that is no id. */
export function idTime(id: string): number | null {
  try {
    return decodeTime(id.slice(id.indexOf('_') + 1));
  } catch {
    return null;
  }
}

/** Deterministic random source (mulberry32) for tests. */
export function seededRandom(seed: number): RandomSource {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** A deterministic generator: same seed and same clock readings give the same ids. */
export function createTestIdGenerator(clock: Clock, seed = 1): IdGenerator {
  return createIdGenerator(clock, seededRandom(seed));
}
