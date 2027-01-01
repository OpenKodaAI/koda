import { describe, expect, it } from 'vitest';
import { fuzzyMatch, splitByRanges, toRanges, wordPrefixMatch } from './fuzzy';

describe('fuzzyMatch', () => {
  it('returns null when the query is not a subsequence', () => {
    expect(fuzzyMatch('xyz', 'Nova')).toBeNull();
    expect(fuzzyMatch('novaa', 'Nova')).toBeNull();
  });

  it('matches an empty query with no ranges', () => {
    expect(fuzzyMatch('  ', 'Nova')).toEqual({ score: 0, ranges: [] });
  });

  it('highlights a contiguous prefix as one range', () => {
    expect(fuzzyMatch('nov', 'Nova')?.ranges).toEqual([[0, 3]]);
  });

  it('prefers word starts over earlier scattered letters', () => {
    // "pr" should hit the P of Pull and the R of requests, not P-u-l-l-r.
    expect(fuzzyMatch('pr', 'Pull requests')?.ranges).toEqual([
      [0, 1],
      [5, 6],
    ]);
  });

  it('ignores case, accents and query whitespace', () => {
    expect(fuzzyMatch('configuracoes', 'Configurações')).not.toBeNull();
    expect(fuzzyMatch('pay saf', 'Pay button ignores first tap on Safari')?.ranges).toEqual([
      [0, 3],
      [32, 35],
    ]);
  });

  it('ranks a prefix match above a buried one', () => {
    const prefix = fuzzyMatch('run', 'Rune')!;
    const buried = fuzzyMatch('run', 'Morning digest runs')!;
    expect(prefix.score).toBeGreaterThan(buried.score);
  });

  it('ranks consecutive letters above scattered ones', () => {
    const tight = fuzzyMatch('pric', 'Read pricing plans')!;
    const loose = fuzzyMatch('pric', 'Product review incident cleanup')!;
    expect(tight.score).toBeGreaterThan(loose.score);
  });

  it('treats camelCase humps as word starts', () => {
    expect(fuzzyMatch('ps', 'pricingService')?.ranges).toEqual([
      [0, 1],
      [7, 8],
    ]);
  });
});

describe('toRanges / splitByRanges', () => {
  it('merges consecutive indices', () => {
    expect(toRanges([0, 1, 2, 5, 7, 8])).toEqual([
      [0, 3],
      [5, 6],
      [7, 9],
    ]);
  });

  it('splits text into matched and plain segments', () => {
    expect(
      splitByRanges('Nova lead', [
        [0, 2],
        [5, 6],
      ]),
    ).toEqual([
      { text: 'No', match: true },
      { text: 'va ', match: false },
      { text: 'l', match: true },
      { text: 'ead', match: false },
    ]);
  });

  it('returns the whole text when nothing matched', () => {
    expect(splitByRanges('Rune', [])).toEqual([{ text: 'Rune', match: false }]);
  });
});

describe('wordPrefixMatch', () => {
  it('needs every query word to start a word', () => {
    expect(wordPrefixMatch('rev', 'Code reviewer')).not.toBeNull();
    expect(wordPrefixMatch('view', 'Code reviewer')).toBeNull();
    expect(wordPrefixMatch('code rev', 'Code reviewer')).not.toBeNull();
    expect(wordPrefixMatch('#412', 'acme/web #412')).not.toBeNull();
  });
});
