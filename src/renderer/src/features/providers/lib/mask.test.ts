import { concealMasked, looksLikeKey } from './mask';

describe('key field helpers', () => {
  it('conceals the masked form with dots for display', () => {
    expect(concealMasked('sk-ant-…4f2a')).toMatch(/^sk-ant-•+4f2a$/);
  });

  it('sanity-checks pasted keys', () => {
    expect(looksLikeKey('sk-ant-0123456789abcdef')).toBe(true);
    expect(looksLikeKey('short')).toBe(false);
    expect(looksLikeKey('sk-ant-0123 456789abcdef')).toBe(false);
  });
});
