import type { EffortLevel } from '@koda/contracts/entities/common';

/** L04 §5.6 canonical ladder, cheapest first (`EFFORT_LEVELS` of the contract, as a value). */
export const EFFORT_LADDER: readonly EffortLevel[] = [
  'none',
  'minimal',
  'low',
  'medium',
  'high',
  'xhigh',
  'max',
];

/**
 * L04 §5.6 "Rounding a saved effort": `[]` → null; a listed level stays; otherwise the level with
 * the smallest ladder distance, ties to the lower one, and never `none` while another level exists.
 */
export function roundEffort(
  saved: EffortLevel,
  efforts: readonly EffortLevel[],
): EffortLevel | null {
  if (efforts.length === 0) return null;
  if (efforts.includes(saved)) return saved;
  const at = EFFORT_LADDER.indexOf(saved);
  const candidates = saved === 'none' ? efforts : efforts.filter((level) => level !== 'none');
  const pool = candidates.length > 0 ? candidates : efforts;
  let best: EffortLevel | null = null;
  let bestDistance = Infinity;
  for (const level of pool) {
    const distance = Math.abs(EFFORT_LADDER.indexOf(level) - at);
    // `efforts` is ascending, so the first level at a distance is the lower one of a tie.
    if (distance < bestDistance) {
      best = level;
      bestDistance = distance;
    }
  }
  return best;
}
