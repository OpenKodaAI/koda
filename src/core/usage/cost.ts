import type { PriceRuleRef } from '@koda/contracts/entities/price';
import type { CostSource, UsageSource } from '@koda/contracts/entities/usage';
import { computeCost, type TokenCounts, type ToolFees } from '@koda/contracts/lib/usage-cost';
import type { PricedRule } from './ports';

export {
  ZERO_COUNTS,
  computeCost,
  promptTokens,
  selectTier,
  type ComputedCost,
  type TokenCounts,
  type ToolFees,
} from '@koda/contracts/lib/usage-cost';

/** What a row stores about its cost (L21 §2.1 `cost_micro` … `price_tier`). */
export interface RowCost {
  costMicro: number | null;
  costSource: CostSource;
  priceRule: PriceRuleRef | null;
  tier: number | null;
}

export interface CostInput {
  source: UsageSource;
  /** `null` = the counts are unknown (no usage and nothing could estimate it). */
  counts: TokenCounts | null;
  toolFees: ToolFees;
  providerCostMicro?: number | undefined;
  runtimeCostMicro?: number | undefined;
  /** Read lazily: only a row that would be computed needs the rule. */
  rule: () => PricedRule | null;
}

const isNothing = (counts: TokenCounts, fees: ToolFees) =>
  Object.values(counts).every((n) => n === 0) && Object.keys(fees).length === 0;

const NONE: RowCost = { costMicro: null, costSource: 'none', priceRule: null, tier: null };

/**
 * Step 4's preference and steps 5–6: `local` costs 0; else provider-reported cost, else computed
 * from the rule at the call's start, else the runtime's estimate, else unknown (`null`, never 0).
 * A `subscription` row's value is the API-equivalent; the split is the generated columns'.
 * Known zero counts with no fee (a rejected call, L21 §5.8) cost 0 under any price: such a row is
 * never `unpriced`, so a run of 429s does not mark the day's sum partial.
 */
export function resolveCost(input: CostInput): RowCost {
  if (input.source === 'local')
    return { costMicro: 0, costSource: 'computed', priceRule: null, tier: null };
  if (input.providerCostMicro !== undefined)
    return {
      costMicro: input.providerCostMicro,
      costSource: 'provider',
      priceRule: null,
      tier: null,
    };
  const priced = input.counts === null ? null : input.rule();
  if (priced && input.counts) {
    const cost = computeCost(input.counts, input.toolFees, priced.rule);
    if (cost.micro !== null)
      return {
        costMicro: cost.micro,
        costSource: 'computed',
        priceRule: { id: priced.id, version: priced.version },
        tier: cost.tier,
      };
  }
  if (input.runtimeCostMicro !== undefined)
    return {
      costMicro: input.runtimeCostMicro,
      costSource: 'runtime',
      priceRule: null,
      tier: null,
    };
  if (input.counts && isNothing(input.counts, input.toolFees))
    return { costMicro: 0, costSource: 'computed', priceRule: null, tier: null };
  return NONE;
}
