import { describe, expect, it } from 'vitest';
import {
  RENDERER_ONLY,
  ftsString,
  prefixQuery,
  queryLength,
  readQuery,
  tokensOf,
  trigramQuery,
} from './query-text';

describe('readQuery (L25 §5.1 rule 1)', () => {
  it('reads scope prefixes unless a scope is given', () => {
    expect(readQuery('@nova', undefined)).toEqual({ text: 'nova', scope: 'agents' });
    expect(readQuery(' #launch ', undefined)).toEqual({ text: 'launch', scope: 'channels' });
    expect(readQuery('>theme', undefined).scope).toBe(RENDERER_ONLY);
    expect(readQuery('/privacy', undefined).scope).toBe(RENDERER_ONLY);
    expect(readQuery('@nova', 'conversations')).toEqual({ text: '@nova', scope: 'conversations' });
    expect(readQuery('plain', undefined)).toEqual({ text: 'plain', scope: undefined });
  });
});

describe('FTS escaping (L25 §7)', () => {
  it('quotes every token and doubles inner quotes', () => {
    expect(ftsString('a"b')).toBe('"a""b"');
    expect(prefixQuery('Pay saf', ['title'])).toBe('{title} : ("pay"* AND "saf"*)');
    expect(prefixQuery('NEAR( "x" * AND', ['body', 'keywords'])).toBe(
      '{body keywords} : ("near"* AND "x"* AND "and"*)',
    );
    expect(prefixQuery('"*"', ['title'])).toBeNull();
  });

  it('strips accents like unicode61 remove_diacritics', () => {
    expect(tokensOf('Configurações  São-Paulo')).toEqual(['configuracoes', 'sao', 'paulo']);
    expect(queryLength('pay saf')).toBe(6);
  });

  it('uses the trigram table only from three characters, as a literal string', () => {
    expect(trigramQuery('ab')).toBeNull();
    expect(trigramQuery('NEAR(')).toBe('{title} : "NEAR("');
    expect(trigramQuery('"q"')).toBe('{title} : """q"""');
  });
});
