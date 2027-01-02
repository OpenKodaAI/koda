import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { gzipSync } from 'node:zlib';
import { describe, expect, it } from 'vitest';
import { ModelProfileSchema } from '@koda/contracts/entities/model';
import { PriceRuleSchema } from '@koda/contracts/entities/price';
import { BRANDS } from '@koda/contracts/providers/brands';
import { isKodaError } from '../kernel';
import { brandOfProvider } from './map-entry';
import { mergeProfile } from './merge';
import { parseKodaOverrides } from './overrides';
import { parsePlans } from './plans';
import { parseSnapshot } from './snapshot';

/** The committed resources (L04 §5.3 "the snapshot … is validated by a unit test"). */
const RESOURCES = join(import.meta.dirname, '..', '..', '..', 'resources');
const read = (name: string) => readFileSync(join(RESOURCES, name));

const body = (value: unknown) => new TextEncoder().encode(JSON.stringify(value));

function rejection(bytes: Uint8Array): { code: string; detail: string } {
  try {
    parseSnapshot(bytes);
  } catch (error) {
    if (isKodaError(error)) return { code: error.code, detail: String(error.detail ?? '') };
    throw error;
  }
  throw new Error('expected a rejection');
}

describe('the committed catalogue snapshot', () => {
  const file = read('catalogue.json.gz');
  const parsed = parseSnapshot(file);

  it('L04 §2.6: only a verified direct model carries the bundled search capability and fee', () => {
    const koda = parseKodaOverrides(read('models.overrides.json'));
    const key = 'anthropic/claude-opus-5-5';
    const entry = parsed.entries.get(key);
    expect(koda?.models[key]?.webSearch).toBe(true);
    expect(entry?.price?.toolFees?.['web_search']?.perCallMicro).toBe(10_000);
    expect(koda?.models['anthropic/claude-sonnet-4-6']?.webSearch).toBeUndefined();
    for (const e of parsed.entries.values()) {
      if (e.provider !== 'anthropic') expect(e.price?.toolFees?.['web_search']).toBeUndefined();
    }
  });
  it('L04 §5.3 R5915: a model of a paid plan has its facts, and no price instead of "free"', () => {
    for (const brand of ['kimi', 'minimax'] as const) {
      const provider = BRANDS[brand].catalogueProvider;
      const models = [...parsed.entries.values()].filter((entry) => entry.provider === provider);
      expect(models.length).toBeGreaterThan(0);
      for (const { fields, price } of models) {
        expect(fields.contextWindow).toBeGreaterThan(100_000);
        expect(price).toBeNull();
      }
    }
  });
  it('parses with the Core schema and stays within the size budget', () => {
    expect(file.byteLength).toBeLessThanOrEqual(600 * 1024);
    expect(parsed.entries.size).toBeGreaterThan(100);
    expect([...parsed.entries.keys()].some((key) => key.startsWith('anthropic/'))).toBe(true);
  });

  it('gives every model a valid merged profile with every listed effort mapped', () => {
    for (const entry of parsed.entries.values()) {
      const outcome = mergeProfile({
        brand: brandOfProvider(entry.provider),
        slug: entry.slug,
        local: false,
        bundled: entry,
        outputPriceMicro: entry.price?.base.output ?? null,
      });
      if (!outcome.ok) throw new Error(`${entry.key}: ${outcome.detail}`);
      expect(ModelProfileSchema.safeParse(outcome.profile).success).toBe(true);
      for (const level of outcome.profile.efforts) {
        if (outcome.profile.runtime === 'native')
          expect(outcome.profile.effortMap[level], entry.key).toBeDefined();
      }
      if (entry.price) expect(PriceRuleSchema.safeParse(entry.price).success).toBe(true);
    }
  });

  const koda = parseKodaOverrides(read('models.overrides.json'));
  if (!koda) throw new Error('invalid overrides file');
  const merged = (key: string) => {
    const entry = parsed.entries.get(key);
    if (!entry) throw new Error(`no ${key}`);
    const outcome = mergeProfile({
      brand: brandOfProvider(entry.provider),
      slug: entry.slug,
      local: false,
      bundled: entry,
      koda: [
        koda.providers[entry.provider],
        entry.fields.family === undefined ? undefined : koda.families[entry.fields.family],
        koda.models[key],
      ],
      outputPriceMicro: entry.price?.base.output ?? null,
    });
    if (!outcome.ok) throw new Error(`${key}: ${outcome.detail}`);
    return { entry, profile: outcome.profile };
  };

  it.each([
    ['openai/text-embedding-3-small', 1536],
    ['openai/text-embedding-3-large', 3072],
    ['openai/text-embedding-ada-002', 1536],
    ['google/gemini-embedding-001', 3072],
    ['google/gemini-embedding-2', 3072],
    ['mistral/mistral-embed', 1024],
  ] as const)('L11 AC 14: %s has a verified native vector width', (key, dimensions) => {
    expect(merged(key).profile).toMatchObject({
      kind: 'embedding',
      embedding: { dimensions, recallFloor: 0.35, vectorOnlyFloor: 0.5 },
    });
  });

  it('L21 §5.3 / AGENTS rule 12: a model offers a 1h cache only with a 1h write price, and explicit caching only where the overrides say so', () => {
    for (const key of parsed.entries.keys()) {
      const { entry, profile } = merged(key);
      // A 1h write would be priced at the 5m rate and labelled `computed` (L21 §5.3 step 3).
      if (profile.cacheTtls.includes('1h')) {
        expect(entry.price?.base.cacheWrite1h, key).toBeDefined();
      }
      if (profile.promptCaching === 'explicit') {
        const family = entry.fields.family;
        const named = [
          koda.providers[entry.provider],
          family === undefined ? undefined : koda.families[family],
          koda.models[key],
        ].some((patch) => patch?.promptCaching === 'explicit');
        expect(named, key).toBe(true);
      }
    }
    // OpenAI caches by itself even though models.dev lists a cache-write price.
    const gpt = [...parsed.entries.keys()].find((key) => key.startsWith('openai/gpt-5'));
    if (!gpt) throw new Error('no openai/gpt-5 model in the snapshot');
    if (parsed.entries.get(gpt)?.price?.base.cacheRead !== undefined) {
      expect(merged(gpt).profile.promptCaching).toBe('automatic');
    }
    const claude = [...parsed.entries.keys()].find((key) => key.startsWith('anthropic/'));
    if (!claude) throw new Error('no anthropic model in the snapshot');
    expect(merged(claude).profile).toMatchObject({ promptCaching: 'explicit', cacheTtls: ['5m'] });
    const routed = [...parsed.entries.keys()].find((key) =>
      key.startsWith('openrouter/anthropic/'),
    );
    if (routed !== undefined) {
      expect(merged(routed).profile).toMatchObject({
        promptCaching: 'explicit',
        cacheTtls: ['5m'],
      });
    }
  });

  it('ships a valid Koda overrides file and plans file', () => {
    expect(parseKodaOverrides(read('models.overrides.json'))).toBeDefined();
    expect(parsePlans(read('plans.json')).length).toBeGreaterThan(0);
  });

  it('hashes the validated content, so a re-encoded equal body has the same sha', () => {
    const again = parseSnapshot(parsed.body);
    expect(again.sha256).toBe(parsed.sha256);
  });
});

describe('parseSnapshot rejects untrusted bodies (brief §4.1)', () => {
  it('rejects non-JSON, a wrong shape and an out-of-range number, naming paths not values', () => {
    expect(rejection(new TextEncoder().encode('<html>')).code).toBe('provider.catalogue_invalid');
    expect(rejection(body({ anthropic: { models: 'nope' } })).code).toBe(
      'provider.catalogue_invalid',
    );
    const huge = rejection(
      body({
        anthropic: {
          id: 'anthropic',
          models: { m: { id: 'm', name: 'secret-looking-name', cost: { input: 1e12, output: 1 } } },
        },
      }),
    );
    expect(huge.code).toBe('provider.catalogue_invalid');
    expect(huge.detail).not.toContain('secret-looking-name');
    expect(huge.detail).not.toContain('1000000000000');
  });

  it('accepts a gzipped body and drops providers Koda does not map', () => {
    const bytes = gzipSync(
      body({
        unknownvendor: { id: 'unknownvendor', models: { x: { id: 'x', name: 'x' } } },
        deepseek: {
          id: 'deepseek',
          models: {
            'deepseek-chat': {
              id: 'deepseek-chat',
              name: 'DeepSeek',
              modalities: { input: ['text'], output: ['text'] },
              limit: { context: 128_000, output: 8_000 },
            },
          },
        },
      }),
    );
    const parsed = parseSnapshot(bytes);
    expect([...parsed.entries.keys()]).toEqual(['deepseek/deepseek-chat']);
  });
});
