import { describe, expect, it } from 'vitest';
import type { MascotSpec } from '@/domain';
import { surpriseMascot } from './mascot';

const current: MascotSpec = { seed: 'nova', shape: 'bean', hue: 'coral', accessory: 'crown' };

function sequence(seed: number): () => number {
  let state = seed;
  return () => {
    state = (state * 9301 + 49297) % 233280;
    return state / 233280;
  };
}

describe('surpriseMascot', () => {
  it('keeps the seed and changes colour or shape', () => {
    for (let run = 1; run <= 20; run++) {
      const next = surpriseMascot(current, sequence(run));
      expect(next.seed).toBe('nova');
      expect(next.hue !== current.hue || next.shape !== current.shape).toBe(true);
    }
  });
});
