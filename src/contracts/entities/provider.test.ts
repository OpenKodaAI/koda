import { describe, expect, expectTypeOf, it } from 'vitest';
import {
  BRANDS,
  COMPILED_EGRESS_HOSTS,
  LOCAL_DISCOVERY_TARGETS,
  PROVIDER_BRANDS,
  SEEDED_BRANDS,
  supportsSubscription,
} from '../providers/brands';
import { AGENT_CLI_KINDS, agentCli } from '../providers/agent-clis';
import type * as views from '../views/platform';
import { ModelDefaultsSchema, ModelProfileSchema, type ModelDefaults } from './model';
import { PRICE_MAX_MICRO_PER_MTOK, PriceRuleSchema } from './price';
import {
  ProviderBrandSchema,
  TestProviderBrandSchema,
  type CredentialView,
  type ModelView,
  type ProviderBrand,
  type ProviderView,
} from './provider';
import { USAGE_PURPOSES, UsageEventInputSchema } from './usage';

const MODEL = 'prv_01J0000000000000000000000A:claude-sonnet-4-5';

/**
 * Zod types an optional field as `T | undefined`; the hand-written views (exactOptionalPropertyTypes)
 * as `T`. Values parsed by the schema never hold an explicit undefined, so compare without it.
 */
type Defined<T> = T extends readonly (infer U)[]
  ? Defined<U>[]
  : T extends object
    ? { [K in keyof T]: Defined<Exclude<T[K], undefined>> }
    : T;

function profile(overrides: Record<string, unknown> = {}) {
  return {
    slug: 'claude-sonnet-4-5',
    name: 'Claude Sonnet 4.5',
    family: 'claude-sonnet',
    kind: 'chat',
    tier: 'balanced',
    input: ['text', 'image'],
    output: ['text'],
    tools: true,
    structuredOutput: true,
    code: true,
    contextWindow: 200_000,
    maxOutput: 64_000,
    promptCaching: 'explicit',
    cacheTtls: ['5m', '1h'],
    nativeCompaction: null,
    contextEditing: false,
    nativeToolSearch: false,
    tokenCountEndpoint: true,
    webSearch: true,
    computerUse: null,
    efforts: ['low', 'medium', 'high'],
    defaultEffort: 'medium',
    effortMap: { low: { kind: 'budget', param: 'thinking', tokens: 1024 } },
    runtime: 'native',
    deprecated: false,
    openWeights: false,
    ...overrides,
  };
}

describe('provider brands (L04 §5.1, §9.1 item 1)', () => {
  it('the contract brand list equals the view union, and the test brand stays out of it', () => {
    expectTypeOf<ProviderBrand>().toEqualTypeOf<views.ProviderBrand>();
    expect(ProviderBrandSchema.options).toEqual([...PROVIDER_BRANDS]);
    expect(ProviderBrandSchema.safeParse('fake').success).toBe(false);
    expect(TestProviderBrandSchema.safeParse('fake').success).toBe(true);
  });

  it('has a table row per brand; subscriptions only where L04 §5.1 lists them', () => {
    expect(Object.keys(BRANDS).sort()).toEqual([...PROVIDER_BRANDS].sort());
    expect(PROVIDER_BRANDS.filter(supportsSubscription).sort()).toEqual(
      AGENT_CLI_KINDS.map((kind) => agentCli(kind).brand).sort(),
    );
    expect(SEEDED_BRANDS).not.toContain('custom');
    expect(SEEDED_BRANDS).not.toContain('acp');
  });

  it('compiles only https hosts and loopback discovery targets', () => {
    for (const host of COMPILED_EGRESS_HOSTS) expect(host).toMatch(/^[a-z0-9.-]+$/);
    expect(COMPILED_EGRESS_HOSTS).toContain('models.dev');
    for (const target of LOCAL_DISCOVERY_TARGETS)
      expect(target.baseUrl).toMatch(/^http:\/\/(127\.0\.0\.1|\[::1\]):\d+$/);
  });
});

describe('views match the schemas (L04 §9.1)', () => {
  it('Provider, Model, Credential and ModelDefaults schemas produce the view types', () => {
    expectTypeOf<
      Defined<ProviderView> extends views.Provider ? true : false
    >().toEqualTypeOf<true>();
    expectTypeOf<Defined<ModelView> extends views.Model ? true : false>().toEqualTypeOf<true>();
    expectTypeOf<
      Defined<CredentialView> extends views.ProviderCredential ? true : false
    >().toEqualTypeOf<true>();
    expectTypeOf<
      Defined<ModelDefaults> extends views.ModelDefaults ? true : false
    >().toEqualTypeOf<true>();
  });

  it('ModelDefaults: chat and coding are null before any connection (breakdown §6 Q2)', () => {
    const empty = {
      chat: null,
      coding: null,
      fast: null,
      title: null,
      fallback: { modelId: null, enabled: true, allowCrossing: false },
      effort: 'medium',
    };
    expect(ModelDefaultsSchema.safeParse(empty).success).toBe(true);
    expect(ModelDefaultsSchema.safeParse({ ...empty, chat: MODEL }).success).toBe(true);
    expect(ModelDefaultsSchema.safeParse({ ...empty, effort: 'turbo' }).success).toBe(false);
  });
});

describe('ModelProfile (L04 §2.6)', () => {
  it('accepts a full profile', () => {
    expect(ModelProfileSchema.safeParse(profile()).success).toBe(true);
  });

  it('defaultEffort is null iff efforts is empty, and one of efforts otherwise', () => {
    expect(
      ModelProfileSchema.safeParse(profile({ efforts: [], defaultEffort: null })).success,
    ).toBe(true);
    expect(
      ModelProfileSchema.safeParse(profile({ efforts: [], defaultEffort: 'low' })).success,
    ).toBe(false);
    expect(ModelProfileSchema.safeParse(profile({ defaultEffort: null })).success).toBe(false);
    expect(ModelProfileSchema.safeParse(profile({ defaultEffort: 'max' })).success).toBe(false);
  });

  it('efforts are strictly ascending on the ladder', () => {
    expect(
      ModelProfileSchema.safeParse(profile({ efforts: ['high', 'low'], defaultEffort: 'low' }))
        .success,
    ).toBe(false);
    expect(
      ModelProfileSchema.safeParse(profile({ efforts: ['low', 'low'], defaultEffort: 'low' }))
        .success,
    ).toBe(false);
  });

  it('refuses unknown fields and an out-of-bounds context window (L04 §7)', () => {
    expect(ModelProfileSchema.safeParse(profile({ extra: 1 })).success).toBe(false);
    expect(ModelProfileSchema.safeParse(profile({ contextWindow: 100_000_001 })).success).toBe(
      false,
    );
  });
});

describe('PriceRule (L04 §2.5, §7)', () => {
  const rule = { base: { input: 3_000_000, output: 15_000_000 }, currency: 'USD' };

  it('takes integer micro-USD per MTok up to $10,000/MTok', () => {
    expect(PriceRuleSchema.safeParse(rule).success).toBe(true);
    const at = (input: number) => ({ ...rule, base: { ...rule.base, input } });
    expect(PriceRuleSchema.safeParse(at(PRICE_MAX_MICRO_PER_MTOK)).success).toBe(true);
    expect(PriceRuleSchema.safeParse(at(PRICE_MAX_MICRO_PER_MTOK + 1)).success).toBe(false);
    expect(PriceRuleSchema.safeParse(at(1.5)).success).toBe(false);
    expect(PriceRuleSchema.safeParse(at(-1)).success).toBe(false);
  });

  it('allows at most 8 tiers and only USD', () => {
    const tiers = Array.from({ length: 9 }, (_, i) => ({ aboveTokens: (i + 1) * 1000, price: {} }));
    expect(PriceRuleSchema.safeParse({ ...rule, tiers }).success).toBe(false);
    expect(PriceRuleSchema.safeParse({ ...rule, currency: 'EUR' }).success).toBe(false);
  });
});

describe('usage (L21 §5.1)', () => {
  it('USAGE_PURPOSES is the closed list, ocr included, retired names absent', () => {
    expect(USAGE_PURPOSES).toContain('ocr');
    expect(USAGE_PURPOSES).toContain('connection-test');
    for (const gone of ['precheck', 'summary', 'tool-model'])
      expect(USAGE_PURPOSES as readonly string[]).not.toContain(gone);
  });

  it('a usage event needs its purpose', () => {
    const shape = UsageEventInputSchema.shape;
    expect(shape.purpose.safeParse(undefined).success).toBe(false);
    expect(shape.purpose.safeParse('chat').success).toBe(true);
  });
});
