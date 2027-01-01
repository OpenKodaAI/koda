import blocksEn from '@/features/chat/components/blocks/i18n/en.json';
import blocksPtBR from '@/features/chat/components/blocks/i18n/pt-BR.json';
import { portuguese } from './portuguese';
import { features } from './registry';

/** Flattens nested translation objects into dotted keys. */
function keysOf(value: unknown, prefix = ''): string[] {
  if (typeof value !== 'object' || value === null) return [prefix];
  return Object.entries(value).flatMap(([key, child]) =>
    keysOf(child, prefix ? `${prefix}.${key}` : key),
  );
}

describe('feature registry', () => {
  it('has unique feature ids', () => {
    const ids = features.map((feature) => feature.id);
    expect(new Set(ids).size).toBe(ids.length);
  });

  it.each(features.map((feature) => [feature.id, feature] as const))(
    '%s has the same keys in every locale',
    (_id, feature) => {
      expect(keysOf(portuguese[feature.id]).sort()).toEqual(keysOf(feature.locales.en).sort());
    },
  );

  it('chat blocks have the same keys in every locale', () => {
    expect(keysOf(blocksPtBR).sort()).toEqual(keysOf(blocksEn).sort());
  });
});
