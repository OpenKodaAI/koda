import type { Model } from '@/domain';
import {
  blendedPrice,
  filterModels,
  formatContext,
  formatPrice,
  sortModels,
  emptyFilter,
} from './models';

const model = (id: string, patch: Partial<Model>): Model => ({
  id,
  providerId: 'anthropic',
  name: id,
  slug: id,
  contextWindow: 200_000,
  inputPricePerMTok: 1,
  outputPricePerMTok: 5,
  capabilities: ['tools'],
  enabled: true,
  tier: 'balanced',
  efforts: [],
  available: true,
  profileSource: 'catalogue',
  kind: 'chat',
  ...patch,
});

const models = [
  model('Opus', {
    tier: 'flagship',
    inputPricePerMTok: 5,
    outputPricePerMTok: 25,
    contextWindow: 1_000_000,
    capabilities: ['vision', 'reasoning'],
  }),
  model('Mini', {
    providerId: 'openai',
    tier: 'fast',
    inputPricePerMTok: 0.4,
    outputPricePerMTok: 1.6,
  }),
  model('Qwen', {
    providerId: 'ollama',
    tier: 'local',
    inputPricePerMTok: 0,
    outputPricePerMTok: 0,
    contextWindow: 128_000,
  }),
];

describe('filterModels', () => {
  it('filters by provider, capability and tier together', () => {
    expect(filterModels(models, { ...emptyFilter, providerId: 'openai' }).map((m) => m.id)).toEqual(
      ['Mini'],
    );
    expect(filterModels(models, { ...emptyFilter, capability: 'vision' }).map((m) => m.id)).toEqual(
      ['Opus'],
    );
    expect(filterModels(models, { ...emptyFilter, tier: 'local', providerId: 'openai' })).toEqual(
      [],
    );
  });

  it('searches name, slug and provider name', () => {
    expect(filterModels(models, { ...emptyFilter, query: 'qw' }).map((m) => m.id)).toEqual([
      'Qwen',
    ]);
    expect(
      filterModels(models, { ...emptyFilter, query: 'OpenAI' }, { openai: 'OpenAI' }).map(
        (m) => m.id,
      ),
    ).toEqual(['Mini']);
  });
});

describe('sortModels', () => {
  it('sorts by price and context in both directions', () => {
    expect(sortModels(models, { key: 'input', direction: 'asc' }).map((m) => m.id)).toEqual([
      'Qwen',
      'Mini',
      'Opus',
    ]);
    expect(sortModels(models, { key: 'context', direction: 'desc' }).map((m) => m.id)).toEqual([
      'Opus',
      'Mini',
      'Qwen',
    ]);
    expect(sortModels(models, { key: 'name', direction: 'asc' }).map((m) => m.id)).toEqual([
      'Mini',
      'Opus',
      'Qwen',
    ]);
  });

  it('does not mutate the input', () => {
    const copy = [...models];
    sortModels(models, { key: 'output', direction: 'desc' });
    expect(models).toEqual(copy);
  });
});

describe('price formatting', () => {
  it('drops cents for whole dollars and keeps them otherwise', () => {
    expect(formatPrice(5)).toBe('$5');
    expect(formatPrice(0.4)).toBe('$0.40');
    expect(formatPrice(2.5)).toBe('$2.50');
    expect(formatPrice(0.014)).toBe('$0.014');
  });

  it('returns null for free models', () => {
    expect(formatPrice(0)).toBeNull();
  });

  it('formats context windows compactly', () => {
    expect(formatContext(1_000_000)).toBe('1M');
    expect(formatContext(200_000)).toBe('200k');
    expect(formatContext(1_500_000, 'pt-BR')).toBe('1,5M');
  });

  it('blends input and output 3:1', () => {
    expect(blendedPrice({ inputPricePerMTok: 3, outputPricePerMTok: 15 })).toBe(6);
  });
});
