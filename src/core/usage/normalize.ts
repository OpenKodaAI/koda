import type { EstimateReason, UsageCounts, UsageEventInput } from '@koda/contracts/entities/usage';
import { ZERO_COUNTS, type TokenCounts, type ToolFees } from './cost';
import type { UsageEstimator } from './ports';

/**
 * Normalising one report (L21 §5.2, §5.8): reported counts are clamped (negative, fractional or
 * unsafe values become 0 and are named for the log); a call without usage takes the estimator's
 * counts and is marked estimated.
 */

export interface NormalisedUsage {
  /** `null` when the call returned no usage and nothing could estimate it. */
  counts: TokenCounts | null;
  estimated: boolean;
  estimateReason: EstimateReason | null;
  toolFees: ToolFees;
  /** Names of the fields that were clamped to 0. */
  clamped: string[];
}

const FIELDS = {
  input: 'inputTokens',
  cacheRead: 'cacheReadTokens',
  cacheWrite5m: 'cacheWrite5mTokens',
  cacheWrite1h: 'cacheWrite1hTokens',
  output: 'outputTokens',
  reasoning: 'reasoningTokens',
  audioIn: 'audioInTokens',
  audioOut: 'audioOutTokens',
  images: 'imageCount',
} as const satisfies Record<keyof TokenCounts, keyof UsageCounts>;

function clampCount(value: number | undefined, name: string, clamped: string[]): number {
  if (value === undefined) return 0;
  if (Number.isSafeInteger(value) && value >= 0) return value;
  clamped.push(name);
  return 0;
}

/** Missing fields are 0; invalid ones are clamped to 0 (L21 §5.2). */
export function normaliseCounts(usage: UsageCounts, clamped: string[]): TokenCounts {
  const counts = { ...ZERO_COUNTS };
  for (const key of Object.keys(FIELDS) as (keyof TokenCounts)[]) {
    const field = FIELDS[key];
    counts[key] = clampCount(usage[field], field, clamped);
  }
  return counts;
}

/** About 31 years: more is not a real tool run, and keeps the cost arithmetic finite. */
const MAX_FEE_SECONDS = 1e9;

/** Call counts must be whole; seconds (`<kind>_seconds`) may be fractional and are bounded. */
function normaliseToolFees(fees: Readonly<Record<string, number>>, clamped: string[]): ToolFees {
  const out: Record<string, number> = {};
  for (const [key, value] of Object.entries(fees)) {
    const seconds = key.endsWith('_seconds');
    const valid = seconds ? value <= MAX_FEE_SECONDS : Number.isSafeInteger(value);
    if (Number.isFinite(value) && value >= 0 && valid) out[key] = value;
    else clamped.push(`toolFees.${key}`);
  }
  return out;
}

/** The reason a no-usage row is estimated: the caller's, else from its status (§5.8). */
function noUsageReason(event: UsageEventInput): EstimateReason {
  return event.estimateReason ?? (event.status === 'aborted' ? 'aborted' : 'no-usage');
}

export function normaliseUsage(
  event: UsageEventInput,
  estimator: UsageEstimator | undefined,
): NormalisedUsage {
  const clamped: string[] = [];
  const toolFees = normaliseToolFees(event.toolFees ?? {}, clamped);
  if (event.usage !== null) {
    const counts = normaliseCounts(event.usage, clamped);
    const reason = event.estimateReason ?? null;
    return { counts, estimated: reason !== null, estimateReason: reason, toolFees, clamped };
  }
  const estimate = estimator?.estimate(event) ?? null;
  const counts = estimate === null ? null : normaliseCounts(estimate, clamped);
  return { counts, estimated: true, estimateReason: noUsageReason(event), toolFees, clamped };
}
