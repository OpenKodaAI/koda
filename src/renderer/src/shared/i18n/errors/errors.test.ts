import { describe, expect, it } from 'vitest';
import { ERROR_CATALOGUE } from '@koda/contracts/errors';
import en from './en.json';
import ptBR from './pt-BR.json';

/** Message keys are the error codes (L00 §4.5); `core.unavailable` nests as `core` → `unavailable`. */
function lookup(bundle: unknown, code: string): unknown {
  return code
    .split('.')
    .reduce<unknown>(
      (node, part) =>
        typeof node === 'object' && node !== null
          ? (node as Record<string, unknown>)[part]
          : undefined,
      bundle,
    );
}

function keysOf(value: unknown, prefix = ''): string[] {
  if (typeof value !== 'object' || value === null) return [prefix];
  return Object.entries(value).flatMap(([key, child]) =>
    keysOf(child, prefix ? `${prefix}.${key}` : key),
  );
}

describe('errors namespace', () => {
  const codes = Object.keys(ERROR_CATALOGUE);

  it.each([
    ['en', en],
    ['pt-BR', ptBR],
  ])('has a non-empty message for every catalogued error code in %s', (_lang, bundle) => {
    for (const code of codes) {
      const text = lookup(bundle, code);
      expect(typeof text, code).toBe('string');
      expect(String(text).trim(), code).not.toBe('');
    }
  });

  it('has no keys outside the catalogue and the same keys in both languages', () => {
    expect(keysOf(en).sort()).toEqual([...codes].sort());
    expect(keysOf(ptBR).sort()).toEqual(keysOf(en).sort());
  });

  it('is translated, not copied', () => {
    const same = codes.filter((code) => lookup(en, code) === lookup(ptBR, code));
    expect(same).toEqual([]);
  });
});
