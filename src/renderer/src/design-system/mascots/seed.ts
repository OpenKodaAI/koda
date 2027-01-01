import type { MascotSpec } from '@/domain';
import { mascotAccessories } from './catalog';
import { mascotHues } from './color';
import { mascotShapes } from './shapes';

/** 32-bit FNV-1a hash of a string. */
export function hashSeed(seed: string): number {
  let hash = 0x811c9dc5;
  for (let i = 0; i < seed.length; i++) {
    hash ^= seed.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193);
  }
  return hash >>> 0;
}

/** Deterministic PRNG (mulberry32) returning floats in [0, 1). */
export function seededRandom(seed: string): () => number {
  let state = hashSeed(seed);
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const pick = <T>(list: readonly T[], random: () => number): T =>
  list[Math.floor(random() * list.length)]!;

/**
 * A full mascot spec from any string. Same seed → same character. About half of the characters
 * wear an accessory, so a team never looks like a costume party.
 */
export function randomMascot(
  seed: string,
  { accessory = 0.5 }: { accessory?: number } = {},
): MascotSpec {
  const random = seededRandom(seed);
  const shape = pick(mascotShapes, random);
  const hue = pick(mascotHues, random);
  const wears = random() < accessory;
  return {
    seed,
    shape,
    hue,
    accessory: wears ? pick(mascotAccessories.slice(1), random) : 'none',
  };
}
