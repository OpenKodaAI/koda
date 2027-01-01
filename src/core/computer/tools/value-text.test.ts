import { describe, expect, it } from 'vitest';
import { hideValues, holdsValue, seekerOf } from './value-text';

const hide = (text: string, value: string, label = 'x') =>
  hideValues(text, [{ label, seeker: seekerOf(value) }]);

describe('a value of the vault in a text (L23 §5.9)', () => {
  it('is found as it stands, in an address, in quotes and in markup', () => {
    const value = 'p&ss "w0rd" é/+';
    const forms = [
      value,
      value.toUpperCase(),
      encodeURIComponent(value),
      encodeURIComponent(value).replaceAll('%20', '+'),
      JSON.stringify(value),
      'p&amp;ss &quot;w0rd&quot; é/+',
      '&#112;&#x26;ss "w0rd" &#233;/+',
      'p\\u0026ss \\"w0rd\\" \\u00e9/+',
    ];
    for (const form of forms) expect(hide(`a ${form} b`, value)).toMatch(/^a "?\[x\]\S{0,2} b$/);
  });

  it('is found with anything between its letters and digits', () => {
    const card = '4111111111111111';
    for (const shown of [
      '4111 1111 1111 1111',
      '4111-1111–1111.1111',
      '4111/1111\\1111\u00a01111',
      '4111\u200b1111\u00ad1111\n  1111',
      '4 1 1 1 · 1111 (1111) 1111',
    ])
      expect(hide(`Card ${shown}, valid`, card)).toBe('Card [x], valid');
    expect(hide('Kx9 canary pass_word', 'Kx9-canary-pass-word')).toBe('[x]');
    expect(hide('123 456', '123456')).toBe('[x]');
  });

  it('of signs alone is found with a space or a dash between them', () => {
    expect(hide('see !@ #$-%^&* now', '!@#$%^&*')).toBe('see [x] now');
  });

  it('that is short is a word of its own, or nothing', () => {
    expect(hide('Ada and Adam, a-da', 'ada')).toBe('[x] and Adam, a-da');
    expect(hide('ab cd', 'abcd')).toBe('ab cd');
  });

  it('leaves every other text as it is', () => {
    const text = 'Order 4111 of 1111 items, 50% off &amp; more \\u0041 %zz';
    expect(hide(text, '4111111111111111')).toBe(text);
    expect(hideValues(text, [])).toBe(text);
  });

  it('is hidden once where two values overlap, and a label is not searched', () => {
    const values = [
      { label: 'filled:password', seeker: seekerOf('password') },
      { label: 'filled:username', seeker: seekerOf('my password') },
    ];
    expect(hideValues('my password', values)).toBe('[filled:username]');
    expect(hideValues('the password', values)).toBe('the [filled:password]');
  });

  it('is found in a file, also with spaces and in UTF-16', () => {
    const seeker = seekerOf('Kx9-canary-pass-word');
    const long = 'x'.repeat(100);
    expect(holdsValue(Buffer.from(`${long}kx9 canary pass word`), seeker)).toBe(true);
    expect(holdsValue(Buffer.from(`${long}Kx9-canary-pass-word`, 'utf16le'), seeker)).toBe(true);
    expect(holdsValue(Buffer.from(`${long}Kx9-canary`), seeker)).toBe(false);
    // Every file has a short value by chance.
    expect(holdsValue(Buffer.from('ada'), seekerOf('ada'))).toBe(false);
  });
});
