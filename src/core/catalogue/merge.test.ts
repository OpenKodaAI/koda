import { describe, expect, it } from 'vitest';
import { entriesOf } from './map-entry';
import { mergeProfile, tierByPrice, type MergeLayers } from './merge';
import type { ModelsDevModel } from './models-dev';

const sonnet: ModelsDevModel = {
  id: 'claude-sonnet',
  name: 'Claude Sonnet',
  tool_call: true,
  modalities: { input: ['text', 'image'], output: ['text'] },
  limit: { context: 200_000, output: 64_000 },
  cost: { input: 3, output: 15, cache_read: 0.3, cache_write: 3.75 },
};

const entry = (m: ModelsDevModel) =>
  entriesOf([{ id: 'anthropic', models: [m] }]).get(`anthropic/${m.id}`);

function merge(layers: Partial<MergeLayers>) {
  const outcome = mergeProfile({
    brand: 'anthropic',
    slug: 'claude-sonnet',
    local: false,
    outputPriceMicro: 15_000_000,
    ...layers,
  });
  if (!outcome.ok) throw new Error(outcome.detail);
  return outcome;
}

describe('mergeProfile (L04 §5.3 merge order)', () => {
  it('L04 §2.6: a user may disable native search but cannot invent provider support', () => {
    expect(merge({ user: { webSearch: true } }).profile.webSearch).toBe(false);
    expect(
      merge({ koda: [{ webSearch: true }], user: { webSearch: false } }).profile.webSearch,
    ).toBe(false);
  });
  it('L04 AC 16: a user override beats runtime-reported, which beats the catalogue, with sources', () => {
    const catalogueOnly = merge({ bundled: entry(sonnet) });
    expect(catalogueOnly.profile.contextWindow).toBe(200_000);
    expect(catalogueOnly.sources.contextWindow).toBe('bundled');

    const reported = merge({
      bundled: entry(sonnet),
      reported: { source: 'runtime', fields: { contextWindow: 1_000_000 } },
    });
    expect(reported.profile.contextWindow).toBe(1_000_000);
    expect(reported.sources.contextWindow).toBe('runtime');

    const user = merge({
      bundled: entry(sonnet),
      reported: { source: 'runtime', fields: { contextWindow: 1_000_000 } },
      user: { contextWindow: 500_000 },
    });
    expect(user.profile.contextWindow).toBe(500_000);
    expect(user.sources.contextWindow).toBe('user');
    expect(user.sources.maxOutput).toBe('bundled');
    expect(user.profileSource).toBe('override');
  });

  it('applies remote over bundled and the Koda overrides file over both', () => {
    const bundled = entry(sonnet);
    const remote = entry({ ...sonnet, limit: { context: 300_000, output: 64_000 } });
    const merged = merge({ bundled, remote, koda: [{ code: true }, undefined] });
    expect(merged.profile.contextWindow).toBe(300_000);
    expect(merged.sources.contextWindow).toBe('remote');
    expect(merged.profile.code).toBe(true);
    expect(merged.sources.code).toBe('koda-overrides');
    expect(merged.profileSource).toBe('catalogue');
  });

  it('infers a profile with nothing known (§5.4 step 2): 8,192 context, 4,096 output, balanced', () => {
    const merged = merge({ slug: 'mystery', outputPriceMicro: null, listing: { name: 'Mystery' } });
    expect(merged.profile).toMatchObject({
      name: 'Mystery',
      contextWindow: 8_192,
      maxOutput: 4_096,
      tier: 'balanced',
      efforts: [],
    });
    expect(merged.profileSource).toBe('inferred');
  });

  it('sets the tier by output price, and local models are local', () => {
    expect(tierByPrice(10_000_000)).toBe('flagship');
    expect(tierByPrice(2_000_000)).toBe('balanced');
    expect(tierByPrice(1_999_999)).toBe('fast');
    expect(tierByPrice(null)).toBe('balanced');
    expect(merge({ bundled: entry(sonnet) }).profile.tier).toBe('flagship');
    expect(merge({ brand: 'ollama', local: true, outputPriceMicro: null }).profile.tier).toBe(
      'local',
    );
    expect(merge({ bundled: entry(sonnet), user: { tier: 'fast' } }).profile.tier).toBe('fast');
  });

  it('rejects a user override that lists an effort with no native mapping or an invalid default', () => {
    const base: MergeLayers = {
      brand: 'anthropic',
      slug: 's',
      local: false,
      outputPriceMicro: null,
    };
    expect(
      mergeProfile({ ...base, brand: 'custom', user: { efforts: ['high'], defaultEffort: 'low' } })
        .ok,
    ).toBe(false);
    expect(mergeProfile({ ...base, user: { contextWindow: -1 } }).ok).toBe(false);
  });
});
