import type { AutoCompactSetting } from './snapshot-row';
import type { ContextLimitInput } from '../ports';

/**
 * Window, buffer and compaction threshold (L07 §5.3, §5.4, AC 7). The formulas match the UI's
 * `compactThreshold()` (`features/chat/lib/context-usage.ts`), so both sides draw the same line.
 */

export const DEFAULT_OUTPUT_RESERVE = 16_000;
export const SUMMARY_RESERVE = 8_000;

/** `limitTokens` = profile `maxInput` when present, else `contextWindow`. */
export function limitTokensOf(limit: ContextLimitInput): number {
  const { maxInput, contextWindow } = limit.profile;
  return maxInput !== undefined && maxInput > 0 ? maxInput : contextWindow;
}

/** `outputReserve = min(profile.maxOutput, agent maxOutputTokens ?? 16,000)`. */
export function outputReserveOf(limit: ContextLimitInput): number {
  const agent = limit.agentMaxOutputTokens ?? DEFAULT_OUTPUT_RESERVE;
  const profile = limit.profile.maxOutput > 0 ? limit.profile.maxOutput : agent;
  return Math.min(profile, agent);
}

/** `bufferTokens = min(⌊0.25·limit⌋, outputReserve + 8,000 + ⌊0.02·limit⌋)`. */
export function bufferTokensFor(limitTokens: number, outputReserve: number): number {
  return Math.min(
    Math.floor(0.25 * limitTokens),
    outputReserve + SUMMARY_RESERVE + Math.floor(0.02 * limitTokens),
  );
}

/** The threshold of a setting, `null` for `off` (the UI's `compactThreshold`). */
export function compactionThreshold(
  limitTokens: number,
  bufferTokens: number,
  setting: AutoCompactSetting,
): number | null {
  if (setting === 'off') return null;
  if (setting === 'auto') return Math.max(0, limitTokens - bufferTokens);
  return Math.round(limitTokens * Math.min(1, Math.max(0, setting)));
}
