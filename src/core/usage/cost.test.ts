import { describe, expect, it } from 'vitest';
import type { PriceRule } from '@koda/contracts/entities/price';
import { ZERO_COUNTS, computeCost, resolveCost, selectTier, type TokenCounts } from './cost';
import type { PricedRule } from './ports';

/** The cost calculator (L21 §5.3), pure. Prices are micro-USD per MTok. */

const counts = (over: Partial<TokenCounts>): TokenCounts => ({ ...ZERO_COUNTS, ...over });

const TIERED: PriceRule = {
  base: { input: 3_000_000, output: 15_000_000, cacheRead: 300_000, cacheWrite5m: 3_750_000 },
  tiers: [
    {
      aboveTokens: 200_000,
      price: { input: 6_000_000, output: 22_500_000, cacheRead: 600_000, cacheWrite5m: 7_500_000 },
    },
  ],
  currency: 'USD',
};

const priced = (rule: PriceRule): PricedRule => ({
  id: 'prr_01JT0000000000000000000001',
  version: 3,
  rule,
});

describe('computeCost', () => {
  it('L21 AC 3: a 250k prompt on a rule tiered above 200k uses the tier for every component', () => {
    const call = counts({ input: 200_000, cacheRead: 40_000, cacheWrite5m: 10_000, output: 2_000 });
    // 200,000 × 6 + 40,000 × 0.6 + 10,000 × 7.5 + 2,000 × 22.5 micro-USD.
    expect(computeCost(call, {}, TIERED)).toEqual({ micro: 1_344_000, tier: 0 });
  });

  it('L21 AC 3: a prompt at or below the threshold is priced on the base', () => {
    const call = counts({ input: 150_000, cacheRead: 40_000, cacheWrite5m: 10_000, output: 2_000 });
    expect(selectTier(TIERED, 200_000)).toBeNull();
    // 150,000 × 3 + 40,000 × 0.3 + 10,000 × 3.75 + 2,000 × 15.
    expect(computeCost(call, {}, TIERED)).toEqual({ micro: 529_500, tier: null });
  });

  it('L21 AC 3: the highest tier whose threshold is below the prompt wins, whatever the order', () => {
    const rule: PriceRule = {
      base: { input: 1_000_000, output: 1_000_000 },
      tiers: [
        { aboveTokens: 500_000, price: { input: 4_000_000 } },
        { aboveTokens: 100_000, price: { input: 2_000_000 } },
      ],
      currency: 'USD',
    };
    expect(computeCost(counts({ input: 300_000 }), {}, rule)).toEqual({ micro: 600_000, tier: 1 });
    expect(computeCost(counts({ input: 600_000 }), {}, rule)).toEqual({
      micro: 2_400_000,
      tier: 0,
    });
  });

  it('L21 AC 4: 5m and 1h cache writes use their own prices; an absent 1h price falls back to 5m', () => {
    const both: PriceRule = {
      base: {
        input: 3_000_000,
        output: 15_000_000,
        cacheWrite5m: 3_750_000,
        cacheWrite1h: 6_000_000,
      },
      currency: 'USD',
    };
    const call = counts({ cacheWrite5m: 1_000, cacheWrite1h: 1_000 });
    expect(computeCost(call, {}, both).micro).toBe(3_750 + 6_000);
    const no1h: PriceRule = {
      base: { input: 3_000_000, output: 15_000_000, cacheWrite5m: 3_750_000 },
      currency: 'USD',
    };
    expect(computeCost(call, {}, no1h).micro).toBe(3_750 + 3_750);
    // Neither write price: both fall back to input; no cache-read price: input too.
    const bare: PriceRule = { base: { input: 3_000_000, output: 15_000_000 }, currency: 'USD' };
    expect(
      computeCost(counts({ cacheWrite5m: 1_000, cacheWrite1h: 1_000, cacheRead: 1_000 }), {}, bare)
        .micro,
    ).toBe(9_000);
  });

  it('rounds half up once per row, not per component', () => {
    const rule: PriceRule = { base: { input: 500_000, output: 500_000 }, currency: 'USD' };
    // 0.5 + 0.5 micro = 1 (per-component rounding would give 2).
    expect(computeCost(counts({ input: 1, output: 1 }), {}, rule).micro).toBe(1);
    expect(computeCost(counts({ input: 1 }), {}, rule).micro).toBe(1);
    const cheap: PriceRule = { base: { input: 400_000, output: 0 }, currency: 'USD' };
    expect(computeCost(counts({ input: 1 }), {}, cheap).micro).toBe(0);
  });

  it('keeps exact integers for large products (BigInt)', () => {
    const rule: PriceRule = {
      base: { input: 10_000_000_000, output: 10_000_000_000 },
      currency: 'USD',
    };
    const call = counts({ input: 900_000_000, output: 900_000_000 });
    expect(computeCost(call, {}, rule).micro).toBe(18_000_000_000_000);
  });

  it('prices audio inside input and output at its own price, falling back to text prices', () => {
    const rule: PriceRule = {
      base: { input: 1_000_000, output: 2_000_000, audioIn: 10_000_000 },
      currency: 'USD',
    };
    // 100 input tokens of which 40 are audio; 10 output of which 10 audio (no audioOut price).
    const call = counts({ input: 100, audioIn: 40, output: 10, audioOut: 10 });
    expect(computeCost(call, {}, rule).micro).toBe(60 + 400 + 20);
  });

  it('adds per-image and per-call fees, and per-hour fees by billed seconds', () => {
    const rule: PriceRule = {
      base: { input: 1_000_000, output: 1_000_000, imageIn: { perImageMicro: 1_200 } },
      toolFees: {
        web_search: { perCallMicro: 10_000 },
        code_execution: { perHourMicro: 50_000 },
      },
      currency: 'USD',
    };
    const fees = { web_search: 3, code_execution_seconds: 36, unknown_tool: 4 };
    // 10 tokens + 2 images × 1,200 + 3 × 10,000 + 36 s of 50,000/h (= 500).
    expect(computeCost(counts({ input: 10, images: 2 }), fees, rule).micro).toBe(
      10 + 2_400 + 30_000 + 500,
    );
  });

  it('ignores the image count when images are priced per token (already in input)', () => {
    const rule: PriceRule = {
      base: { input: 1_000_000, output: 1_000_000, imageIn: { perMTok: 1_000_000 } },
      currency: 'USD',
    };
    expect(computeCost(counts({ input: 10, images: 5 }), {}, rule).micro).toBe(10);
  });
});

describe('resolveCost', () => {
  const rule = priced({ base: { input: 1_000_000, output: 1_000_000 }, currency: 'USD' });
  const call = counts({ input: 100, output: 50 });

  it('L21 AC 5: a provider-reported cost wins over the price rule', () => {
    const cost = resolveCost({
      source: 'api',
      counts: call,
      toolFees: {},
      providerCostMicro: 777,
      rule: () => rule,
    });
    expect(cost).toEqual({ costMicro: 777, costSource: 'provider', priceRule: null, tier: null });
  });

  it('computes from the rule and snapshots its id and version', () => {
    const cost = resolveCost({ source: 'api', counts: call, toolFees: {}, rule: () => rule });
    expect(cost).toEqual({
      costMicro: 150,
      costSource: 'computed',
      priceRule: { id: rule.id, version: 3 },
      tier: null,
    });
  });

  it('falls back to the runtime estimate, then to unknown (null, never 0)', () => {
    expect(
      resolveCost({
        source: 'subscription',
        counts: call,
        toolFees: {},
        runtimeCostMicro: 42,
        rule: () => null,
      }),
    ).toMatchObject({ costMicro: 42, costSource: 'runtime' });
    expect(resolveCost({ source: 'api', counts: call, toolFees: {}, rule: () => null })).toEqual({
      costMicro: null,
      costSource: 'none',
      priceRule: null,
      tier: null,
    });
  });

  it('L21 AC 7: a local row costs 0 without reading a rule', () => {
    const cost = resolveCost({
      source: 'local',
      counts: call,
      toolFees: {},
      rule: () => {
        throw new Error('no rule for local rows');
      },
    });
    expect(cost).toEqual({ costMicro: 0, costSource: 'computed', priceRule: null, tier: null });
  });

  it('known zero counts (a rejected call) cost 0 even with no price rule; never unpriced (adv-m3 renderer #2)', () => {
    expect(
      resolveCost({ source: 'api', counts: ZERO_COUNTS, toolFees: {}, rule: () => null }),
    ).toEqual({ costMicro: 0, costSource: 'computed', priceRule: null, tier: null });
    expect(
      resolveCost({
        source: 'api',
        counts: ZERO_COUNTS,
        toolFees: { web_search: 1 },
        rule: () => null,
      }),
    ).toMatchObject({ costMicro: null, costSource: 'none' });
  });

  it('does not compute a cost from unknown counts', () => {
    const cost = resolveCost({ source: 'api', counts: null, toolFees: {}, rule: () => rule });
    expect(cost).toMatchObject({ costMicro: null, costSource: 'none' });
  });
});
