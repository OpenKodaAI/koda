import { describe, expect, it } from 'vitest';
import { isOpenableExternalUrl, type ExternalUrlSource } from './external-url';

type Row = [url: string, server: boolean, link: boolean];

// L03 §5.12 table and L01 §10.33 cases first, then the edge cases of the rule.
const ROWS: Row[] = [
  // L01 AC 33
  ['https://example.com', true, true],
  ['http://127.0.0.1:5173', true, true],
  ['http://example.com', false, true],
  ['mailto:a@b.c', false, true],
  ['file:///tmp/x', false, false],
  ['smb://h/s', false, false],
  ['javascript:x', false, false],
  // https
  ['https://example.com/path?q=1#frag', true, true],
  ['HTTPS://EXAMPLE.COM/', true, true],
  ['https://xn--bcher-kva.example/', true, true],
  // http loopback forms
  ['http://localhost:3000/cb', true, true],
  ['http://LOCALHOST/', true, true],
  ['http://127.8.9.10/', true, true],
  ['http://[::1]:47613/callback', true, true],
  ['http://127.1/', true, true], // the WHATWG parser normalises it to 127.0.0.1
  // http lookalikes that are not loopback
  ['http://localhost.evil.com/', false, true],
  ['http://127.0.0.1.evil.com/', false, true],
  ['http://128.0.0.1/', false, true],
  ['http://[::2]/', false, true],
  ['http://0.0.0.0/', false, true],
  // userinfo is refused for both sources
  ['https://user:pass@example.com/', false, false],
  ['https://user@example.com/', false, false],
  ['https://@example.com/', false, false],
  ['http://user@127.0.0.1/', false, false],
  ['https://example.com/path@not-userinfo', true, true],
  // control characters and whitespace
  ['https://exa\tmple.com/', false, false],
  ['https://example.com/\nfoo', false, false],
  ['https://example.com/\u0000', false, false],
  ['https://example.com/\u0085', false, false],
  [' https://example.com/', false, false],
  ['https://example.com/ ', false, false],
  // other schemes
  ['data:text/html,<script>alert(1)</script>', false, false],
  ['vbscript:msgbox', false, false],
  ['ftp://example.com/', false, false],
  ['ws://127.0.0.1/', false, false],
  ['koda-blob://abc', false, false],
  ['vscode://file/etc/passwd', false, false],
  ['ms-settings:privacy', false, false],
  ['about:blank', false, false],
  ['mailto:', false, false],
  // not URLs
  ['', false, false],
  ['example.com', false, false],
  ['//example.com/', false, false],
  ['https://', false, false],
  ['http://', false, false],
  [`https://example.com/${'a'.repeat(9_000)}`, false, false],
];

describe('isOpenableExternalUrl (L03 §5.12)', () => {
  it.each(ROWS)('%s → server %s, link %s', (url, server, link) => {
    expect(isOpenableExternalUrl(url, 'server')).toBe(server);
    expect(isOpenableExternalUrl(url, 'link')).toBe(link);
  });

  it('never allows more for server than for link', () => {
    for (const [url] of ROWS) {
      if (isOpenableExternalUrl(url, 'server'))
        expect(isOpenableExternalUrl(url, 'link')).toBe(true);
    }
  });

  it('refuses an unknown source', () => {
    expect(isOpenableExternalUrl('https://example.com', 'other' as ExternalUrlSource)).toBe(false);
  });
});
