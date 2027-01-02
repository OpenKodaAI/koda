import type { ReasoningEffort } from '@/domain';

/**
 * The canonical effort ladder of L04 §5.6, cheapest first. A model's profile lists the subset it
 * accepts (`Model.efforts`); the slider shows exactly those.
 */
export const EFFORT_LADDER: readonly ReasoningEffort[] = [
  'none',
  'minimal',
  'low',
  'medium',
  'high',
  'xhigh',
  'max',
  'ultra',
];

/**
 * Where a saved level is on the ladder of a model (L04 §5.6, the rule of `resolveEffort`): itself,
 * or the nearest one, the lower of two. `none` and `ultra` only when there is nothing else: the
 * first turns thinking off, the second starts helpers.
 */
export function nearestEffort(
  saved: ReasoningEffort,
  levels: readonly ReasoningEffort[],
): ReasoningEffort | null {
  if (levels.includes(saved)) return saved;
  const at = EFFORT_LADDER.indexOf(saved);
  const usual = levels.filter((level) => level !== 'none' && level !== 'ultra');
  const away = (level: ReasoningEffort) => Math.abs(EFFORT_LADDER.indexOf(level) - at);
  return (usual.length > 0 ? usual : levels).reduce<ReasoningEffort | null>(
    (best, level) => (best === null || away(level) < away(best) ? level : best),
    null,
  );
}

/** Levels in ladder order, whatever order they were given in. */
export function sortEfforts(levels: Iterable<ReasoningEffort>): ReasoningEffort[] {
  const set = new Set(levels);
  return EFFORT_LADDER.filter((level) => set.has(level));
}

/** Nearest step for a 0–1 position along a track of `count` steps (clamped). */
export function effortStepFromRatio(ratio: number, count: number): number {
  const last = Math.max(0, count - 1);
  if (!Number.isFinite(ratio)) return 0;
  return Math.min(last, Math.max(0, Math.round(ratio * last)));
}

/** Step after a key press, or `null` when the key does not move the slider. */
export function nextEffortStep(index: number, key: string, count: number): number | null {
  const last = Math.max(0, count - 1);
  switch (key) {
    case 'ArrowRight':
    case 'ArrowUp':
    case 'PageUp':
      return Math.min(last, index + 1);
    case 'ArrowLeft':
    case 'ArrowDown':
    case 'PageDown':
      return Math.max(0, index - 1);
    case 'Home':
      return 0;
    case 'End':
      return last;
    default:
      return null;
  }
}

/**
 * Whether the model thinks as hard as it can: at its last level, and at `max` also when `ultra` is
 * above it, which adds helpers and not thought. One level alone is no maximum.
 */
export function isMaximumEffort(
  level: ReasoningEffort,
  levels: readonly ReasoningEffort[] = [],
): boolean {
  const at = nearestEffort(level, levels);
  return levels.length > 1 && (at === levels.at(-1) || at === 'max');
}
