import { hunkSegments, tokenize, wordDiff } from './word-diff';

describe('word-level diff', () => {
  it('tokenizes words, whitespace and punctuation separately', () => {
    expect(tokenize('foo(bar, 12);')).toEqual(['foo', '(', 'bar', ',', ' ', '12', ')', ';']);
  });

  it('marks only the words that changed', () => {
    const diff = wordDiff(
      '  return Math.round(plan.monthly * 12 * 0.8);',
      '  return Math.round(plan.monthly * 12 * (1 - discount));',
    );
    expect(diff).not.toBeNull();
    const changedDel = diff!.del.filter((s) => s.changed).map((s) => s.text);
    const changedAdd = diff!.add.filter((s) => s.changed).map((s) => s.text);
    expect(changedDel.join('')).toBe('0.8');
    expect(changedAdd.join('')).toContain('discount');
    expect(diff!.add.map((s) => s.text).join('')).toBe(
      '  return Math.round(plan.monthly * 12 * (1 - discount));',
    );
  });

  it('gives up on unrelated lines', () => {
    expect(wordDiff('export const PLANS: Plan[] = [', '}')).toBeNull();
  });

  it('pairs runs of removed and added lines inside a hunk', () => {
    const segments = hunkSegments([
      { kind: 'context', content: 'a' },
      { kind: 'del', content: 'const total = price * 2;' },
      { kind: 'add', content: 'const total = price * seats;' },
      { kind: 'add', content: 'log(total);' },
    ]);
    expect(segments[0]).toBeUndefined();
    expect(segments[1]?.some((s) => s.changed && s.text === '2')).toBe(true);
    expect(segments[2]?.some((s) => s.changed && s.text === 'seats')).toBe(true);
    expect(segments[3]).toBeUndefined();
  });
});
