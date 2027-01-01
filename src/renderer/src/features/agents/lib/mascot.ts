import type { MascotSpec } from '@/domain';
import { randomMascot } from '@/design-system/mascots';

/**
 * "Surprise me": a new colour, shape and (usually) an accessory. The seed stays, so the fur and
 * blink rhythm keep the agent's own character.
 */
export function surpriseMascot(
  current: MascotSpec,
  random: () => number = Math.random,
): MascotSpec {
  for (let attempt = 0; attempt < 8; attempt++) {
    const next = randomMascot(random().toString(36).slice(2, 10), { accessory: 0.75 });
    const changed = next.hue !== current.hue || next.shape !== current.shape;
    if (changed || attempt === 7) return { ...next, seed: current.seed };
  }
  return current;
}
