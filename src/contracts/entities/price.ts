import * as z from 'zod';
import { idSchema } from '../schemas/ids';

/**
 * Versioned price rules (L04 §2.5, §7). Prices are integer micro-USD per 1,000,000 tokens; the
 * upper bound is $10,000/MTok (§7). A rule is append-only: a change inserts version n+1 and ledger
 * rows keep the `(id, version)` they were priced with (L21 §2.1).
 */

/** $10,000 per MTok in micro-USD (L04 §7). */
export const PRICE_MAX_MICRO_PER_MTOK = 10_000_000_000;
/** A per-call or per-hour fee bound: $10,000. */
const FEE_MAX_MICRO = 10_000_000_000;

export const MicroPerMTokSchema = z.number().int().min(0).max(PRICE_MAX_MICRO_PER_MTOK);
const FeeMicro = z.number().int().min(0).max(FEE_MAX_MICRO);

export const PriceComponentsSchema = z.strictObject({
  input: MicroPerMTokSchema,
  /** Includes reasoning tokens. */
  output: MicroPerMTokSchema,
  cacheRead: MicroPerMTokSchema.optional(),
  cacheWrite5m: MicroPerMTokSchema.optional(),
  cacheWrite1h: MicroPerMTokSchema.optional(),
  audioIn: MicroPerMTokSchema.optional(),
  audioOut: MicroPerMTokSchema.optional(),
  imageIn: z
    .union([
      z.strictObject({ perImageMicro: FeeMicro }),
      z.strictObject({ perMTok: MicroPerMTokSchema }),
    ])
    .optional(),
});
export type PriceComponents = z.infer<typeof PriceComponentsSchema>;

export const PriceRuleSchema = z.strictObject({
  base: PriceComponentsSchema,
  /** The whole request uses the highest tier whose `aboveTokens` is below the prompt (L21 §5.3). */
  tiers: z
    .array(
      z.strictObject({
        aboveTokens: z.number().int().min(1).max(100_000_000),
        price: PriceComponentsSchema.partial(),
      }),
    )
    .max(8)
    .optional(),
  /** Per-call fees of server-side tools, keyed by tool kind (`web_search`, `code_execution`, …). */
  toolFees: z
    .record(
      z.string().min(1).max(64),
      z.strictObject({ perCallMicro: FeeMicro.optional(), perHourMicro: FeeMicro.optional() }),
    )
    .optional(),
  currency: z.literal('USD'),
});
export type PriceRule = z.infer<typeof PriceRuleSchema>;

export const PriceRuleIdSchema = idSchema('prr');

/** L04 §2.5 `source`: a `user` rule beats `models.dev` and `koda` for the same key and time. */
export const PRICE_RULE_SOURCES = ['models.dev', 'koda', 'user'] as const;
export const PriceRuleSourceSchema = z.enum(PRICE_RULE_SOURCES);
export type PriceRuleSource = z.infer<typeof PriceRuleSourceSchema>;

/** What a ledger row snapshots (L21 §2.1 `price_rule_id`, `price_rule_version`). */
export const PriceRuleRefSchema = z.strictObject({
  id: PriceRuleIdSchema,
  version: z.number().int().min(1),
});
export type PriceRuleRef = z.infer<typeof PriceRuleRefSchema>;
