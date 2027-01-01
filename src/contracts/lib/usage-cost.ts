import type { PriceComponents, PriceRule } from '../entities/price';

/**
 * The cost calculator (L21 §5.3), pure. Prices are integer micro-USD per 1,000,000 tokens; the
 * token products are summed as BigInt and rounded half up once per row, then per-image and
 * per-call fees (already integers) are added.
 */

/** Normalised counts of one ledger row (L21 §2.1; every value a non-negative safe integer). */
export interface TokenCounts {
  input: number;
  cacheRead: number;
  cacheWrite5m: number;
  cacheWrite1h: number;
  /** Includes reasoning. */
  output: number;
  reasoning: number;
  /** Subsets of `input` and `output` (providers count audio inside them, L21 §2.1). */
  audioIn: number;
  audioOut: number;
  images: number;
}

export const ZERO_COUNTS: TokenCounts = {
  input: 0,
  cacheRead: 0,
  cacheWrite5m: 0,
  cacheWrite1h: 0,
  output: 0,
  reasoning: 0,
  audioIn: 0,
  audioOut: 0,
  images: 0,
};

/** Server-side tool use: `<kind>` = calls, `<kind>_seconds` = billed seconds (L21 §2.1). */
export type ToolFees = Readonly<Record<string, number>>;

export interface ComputedCost {
  /** `null` only when the figure does not fit a safe integer. */
  micro: number | null;
  /** Index into `rule.tiers` of the tier applied; `null` = base. */
  tier: number | null;
}

const MTOK = 1_000_000n;
const HOUR_MS = 3_600_000n;
/** Common denominator of `tokens × price / MTok` and `ms × perHour / hour`. */
const DENOMINATOR = MTOK * HOUR_MS;
const SECONDS_SUFFIX = '_seconds';

/** `prompt = input + cache_read + cache_write_5m + cache_write_1h` (step 1). */
export function promptTokens(c: TokenCounts): number {
  return c.input + c.cacheRead + c.cacheWrite5m + c.cacheWrite1h;
}

/** Step 2: the tier with the largest `aboveTokens < prompt`, else `null` (base). */
export function selectTier(rule: PriceRule, prompt: number): number | null {
  let chosen: number | null = null;
  let best = -1;
  (rule.tiers ?? []).forEach((tier, index) => {
    if (tier.aboveTokens < prompt && tier.aboveTokens > best) {
      best = tier.aboveTokens;
      chosen = index;
    }
  });
  return chosen;
}

/** The tier's components override the base field by field, for the whole request. */
function componentsFor(rule: PriceRule, tier: number | null): PriceComponents {
  const base = rule.base;
  const over = tier === null ? undefined : rule.tiers?.[tier]?.price;
  if (!over) return base;
  const merged: PriceComponents = {
    input: over.input ?? base.input,
    output: over.output ?? base.output,
  };
  for (const key of [
    'cacheRead',
    'cacheWrite5m',
    'cacheWrite1h',
    'audioIn',
    'audioOut',
    'imageIn',
  ] as const) {
    const value = over[key] ?? base[key];
    if (value !== undefined) Object.assign(merged, { [key]: value });
  }
  return merged;
}

function own<T>(record: Readonly<Record<string, T>> | undefined, key: string): T | undefined {
  return record !== undefined && Object.hasOwn(record, key) ? record[key] : undefined;
}

const big = (n: number): bigint => BigInt(n);

/** Steps 1–3 for one row priced with `rule`. */
export function computeCost(
  counts: TokenCounts,
  toolFees: ToolFees,
  rule: PriceRule,
): ComputedCost {
  const tier = selectTier(rule, promptTokens(counts));
  const p = componentsFor(rule, tier);
  // Missing component prices (step 3): cache read and 5m write fall back to input, the 1h write
  // to the 5m write, audio to input/output.
  const cacheRead = p.cacheRead ?? p.input;
  const cacheWrite5m = p.cacheWrite5m ?? p.input;
  const cacheWrite1h = p.cacheWrite1h ?? cacheWrite5m;
  const audioInTokens = Math.min(counts.audioIn, counts.input);
  const audioOutTokens = Math.min(counts.audioOut, counts.output);

  let tokenProducts =
    big(counts.input - audioInTokens) * big(p.input) +
    big(audioInTokens) * big(p.audioIn ?? p.input) +
    big(counts.cacheRead) * big(cacheRead) +
    big(counts.cacheWrite5m) * big(cacheWrite5m) +
    big(counts.cacheWrite1h) * big(cacheWrite1h) +
    big(counts.output - audioOutTokens) * big(p.output) +
    big(audioOutTokens) * big(p.audioOut ?? p.output);
  tokenProducts *= HOUR_MS;

  let fees = 0n;
  if (p.imageIn && 'perImageMicro' in p.imageIn)
    fees += big(counts.images) * big(p.imageIn.perImageMicro);
  // An `imageIn.perMTok` price is already inside the input tokens the provider counted.
  for (const [key, amount] of Object.entries(toolFees)) {
    if (key.endsWith(SECONDS_SUFFIX)) {
      const perHour = own(rule.toolFees, key.slice(0, -SECONDS_SUFFIX.length))?.perHourMicro;
      if (perHour !== undefined)
        tokenProducts += big(Math.round(amount * 1000)) * big(perHour) * MTOK;
    } else {
      const perCall = own(rule.toolFees, key)?.perCallMicro;
      if (perCall !== undefined) fees += big(Math.floor(amount)) * big(perCall);
    }
  }

  const total = (tokenProducts + DENOMINATOR / 2n) / DENOMINATOR + fees;
  const micro = total <= BigInt(Number.MAX_SAFE_INTEGER) ? Number(total) : null;
  return { micro, tier };
}
