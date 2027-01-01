import { createHash } from 'node:crypto';
import {
  MASCOT_ACCESSORIES,
  MASCOT_HUES,
  MASCOT_SHAPES,
  type MascotSpec,
} from '@koda/contracts/entities/agent-parts';

/**
 * A face for an agent that nobody drew one for. It comes from the name, so the same request makes
 * the same character, and a colour that the team does not have yet goes first.
 */
export function faceOf(name: string, taken: ReadonlySet<string>): MascotSpec {
  const hash = createHash('sha256').update(name.normalize('NFKC').toLowerCase()).digest();
  const pick = <T>(list: readonly T[], byte: number): T => list[(hash[byte] ?? 0) % list.length]!;
  const free = MASCOT_HUES.filter((hue) => !taken.has(hue));
  const wears = (hash[3] ?? 0) % 2 === 0;
  return {
    seed: hash.toString('hex', 0, 8),
    shape: pick(MASCOT_SHAPES, 1),
    hue: pick(free.length > 0 ? free : MASCOT_HUES, 2),
    accessory: wears ? pick(MASCOT_ACCESSORIES, 4) : 'none',
  };
}
