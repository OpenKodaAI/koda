import { describe, expect, it } from 'vitest';
import { basicToken, normaliseHost, parseAuthority } from './http-head';

describe('proxy request heads (L09 §5.11; adv-m3 guardrails #20)', () => {
  it('host names are checked against the DNS grammar before any policy or lookup', () => {
    for (const bad of [
      'evil\0.pypi.org',
      'pypi.org%2e',
      'a b',
      'x..y',
      '-x.org',
      `${'a'.repeat(64)}.org`,
    ])
      expect(normaliseHost(bad), JSON.stringify(bad)).toBeNull();
    expect(normaliseHost('PyPI.org.')).toBe('pypi.org');
    expect(normaliseHost('::1')).toBe('::1');
    expect(parseAuthority('pypi.org%00:443', null)).toBeNull();
    expect(parseAuthority('evil%00.test:443', null)).toBeNull();
    expect(parseAuthority('PyPI.org.:443', null)).toEqual({ host: 'pypi.org', port: 443 });
  });

  it('an address in another form is the address, on every system (R4854)', () => {
    for (const [given, host] of [
      ['127.1', '127.0.0.1'],
      ['0', '0.0.0.0'],
      ['0x7f.1', '127.0.0.1'],
      ['2852039166', '169.254.169.254'],
      ['0251.0376.0251.0376', '169.254.169.254'],
      ['site.test.127.1', null],
      ['999.1.1.1', null],
      ['0xg', '0xg'],
    ] as const)
      expect(normaliseHost(given), given).toBe(host);
  });

  it('only the user of the proxy carries a token', () => {
    const basic = (text: string) => `Basic ${Buffer.from(text).toString('base64')}`;
    expect(basicToken(basic('koda:tok'))).toBe('tok');
    for (const bad of [undefined, '', 'Bearer tok', basic('koda:'), basic('other:tok'), 'Basic !'])
      expect(basicToken(bad), String(bad)).toBeNull();
  });
});
