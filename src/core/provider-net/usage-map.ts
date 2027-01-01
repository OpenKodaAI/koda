import type { LanguageModelUsage, ProviderMetadata } from 'ai';
import * as z from 'zod';
import type { UsageCounts } from '@koda/contracts/entities/usage';

/**
 * AI SDK 7 usage → ledger counts (L21 §5.2 field table, row "AI SDK 7"). Provider metadata is
 * vendor data: it is Zod-parsed before use and ignored when it does not match.
 */

const Count = z.number().int().min(0);

/** Anthropic's raw usage in `providerMetadata.anthropic.usage` (`m2-verify` item 3). */
const AnthropicUsageSchema = z.object({
  cache_creation: z
    .object({
      ephemeral_5m_input_tokens: Count.nullish(),
      ephemeral_1h_input_tokens: Count.nullish(),
    })
    .nullish(),
});

/** OpenRouter `usage.cost` in USD (`compatibility: 'strict'`; L21 §5.3 step 4a, AC 5). */
const OpenRouterMetaSchema = z.object({
  usage: z.object({ cost: z.number().finite().min(0).optional() }).optional(),
});

function cacheWriteSplit(
  cacheWrite: number,
  metadata: ProviderMetadata | undefined,
): { cacheWrite5mTokens: number; cacheWrite1hTokens: number } {
  const parsed = AnthropicUsageSchema.safeParse(metadata?.anthropic?.usage);
  const split = parsed.success ? parsed.data.cache_creation : undefined;
  const oneHour = split?.ephemeral_1h_input_tokens ?? 0;
  if (split && oneHour > 0 && oneHour <= cacheWrite)
    return { cacheWrite5mTokens: cacheWrite - oneHour, cacheWrite1hTokens: oneHour };
  // Unknown TTL → 5m (L21 §5.2).
  return { cacheWrite5mTokens: cacheWrite, cacheWrite1hTokens: 0 };
}

/** The counts of one call, or `null` when the vendor reported none (L21 §5.8 estimates them). */
export function usageCounts(
  usage: LanguageModelUsage | undefined,
  metadata: ProviderMetadata | undefined,
): UsageCounts | null {
  if (!usage || (usage.inputTokens === undefined && usage.outputTokens === undefined)) return null;
  const cacheRead = usage.inputTokenDetails.cacheReadTokens ?? 0;
  const cacheWrite = usage.inputTokenDetails.cacheWriteTokens ?? 0;
  const input =
    usage.inputTokenDetails.noCacheTokens ??
    Math.max(0, (usage.inputTokens ?? 0) - cacheRead - cacheWrite);
  return {
    inputTokens: input,
    cacheReadTokens: cacheRead,
    ...cacheWriteSplit(cacheWrite, metadata),
    outputTokens: usage.outputTokens ?? 0,
    reasoningTokens: usage.outputTokenDetails.reasoningTokens ?? 0,
  };
}

/** OpenRouter's billed cost in micro-USD, or `undefined` (then F computes it). */
export function providerCostMicro(metadata: ProviderMetadata | undefined): number | undefined {
  const parsed = OpenRouterMetaSchema.safeParse(metadata?.openrouter);
  const cost = parsed.success ? parsed.data.usage?.cost : undefined;
  return cost === undefined ? undefined : Math.round(cost * 1_000_000);
}
