import { maskKey } from './mask-key';

describe('maskKey', () => {
  it('keeps the vendor prefix and the last four characters', () => {
    expect(maskKey('sk-ant-api03-abcdefghijklmnop4f2a')).toBe('sk-ant-…4f2a');
    expect(maskKey('sk-proj-abcdefghijklmnopqrstu9c1e')).toBe('sk-proj-…9c1e');
    expect(maskKey('sk-or-v1-0123456789abcdefe02d')).toBe('sk-or-…e02d');
    expect(maskKey('xai-0123456789abcdef77ab')).toBe('xai-…77ab');
  });

  it('shows only the tail for unknown formats', () => {
    expect(maskKey('  0123456789abcdefWXYZ ')).toBe('…WXYZ');
  });

  it('never echoes short secrets', () => {
    expect(maskKey('abc')).toBe('••••');
    expect(maskKey('abcdefgh')).toBe('••••••••');
  });
});
