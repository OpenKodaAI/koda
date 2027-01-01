import { describe, expect, it } from 'vitest';
import {
  CONVERT_MS,
  MAX_CONVERT_CHARS,
  htmlToMarkdown,
  htmlToText,
  stripDropped,
  titleOf,
} from './html';

/**
 * adv-m3 tools #7: converting a fetched page is bounded work. Measured at the fix (this machine,
 * 10 MiB inputs): the linear scanner ≤ 0.4 s on any input, text ≤ 0.12 s and Markdown ≤ 1.2 s
 * (the 1 s Turndown limit plus the text fallback) on the 2 MiB the converters see; before it,
 * 256 KiB of nested `<div>` took Turndown over 20 s and the lazy tag regexes were quadratic.
 * The bounds below are generous for slow CI machines; what they catch is the quadratic case.
 */

const MiB = 1024 * 1024;
const time = (fn: () => unknown) => {
  const start = performance.now();
  fn();
  return performance.now() - start;
};

const HOSTILE: Record<string, string> = {
  'unclosed <script> repeated': '<script '.repeat((10 * MiB) / 8),
  'unclosed <title> repeated': '<title>'.repeat((10 * MiB) / 7),
  'a run of <': '<'.repeat(10 * MiB),
  '<p without >': '<p'.repeat((10 * MiB) / 2),
  'unclosed comments': '<!--'.repeat((10 * MiB) / 4),
  'nested <div>': '<div>'.repeat((10 * MiB) / 5),
  'nested tables': '<table><tr><td>'.repeat((10 * MiB) / 15),
};

describe('web_fetch HTML conversion is bounded (adv-m3 tools #7)', () => {
  it.each(Object.entries(HOSTILE))('%s: scanner, text and title stay linear', (_name, html) => {
    expect(time(() => stripDropped(html))).toBeLessThan(5_000);
    expect(time(() => htmlToText(html))).toBeLessThan(5_000);
    expect(time(() => titleOf(html))).toBeLessThan(1_000);
  });

  it('Markdown conversion past its hard limit falls back to text', () => {
    const html = `<h1>Top</h1>${'<div>'.repeat(60_000)}tail`;
    let out = '';
    const ms = time(() => {
      out = htmlToMarkdown(html, 200);
    });
    expect(ms).toBeLessThan(200 + 5_000);
    expect(out).toContain('Top');
    expect(out).toContain('tail');
  });

  it('the converters see at most MAX_CONVERT_CHARS', () => {
    const html = `<p>${'a'.repeat(MAX_CONVERT_CHARS)}</p><p>beyond the cap</p>`;
    expect(htmlToText(html)).not.toContain('beyond the cap');
    expect(CONVERT_MS).toBeLessThanOrEqual(1_000);
  });

  it('keeps the conversions correct', () => {
    const page =
      '<html><head><TITLE>A &amp; B</TITLE><style>p{}</style></head><body>' +
      '<!-- note --><h1>Hello</h1><p>One <b>two</b></p><Script>alert(1)</sCript>' +
      '<ul><li>x</li><li>y</li></ul></body></html>';
    expect(titleOf(page)).toBe('A & B');
    const text = htmlToText(page);
    expect(text).toBe('Hello\n\nOne two\n\nx\n\ny');
    expect(text).not.toContain('alert');
    const markdown = htmlToMarkdown(page);
    expect(markdown).toContain('# Hello');
    expect(markdown).toContain('**two**');
    expect(markdown).not.toContain('alert');
    // An element that is never closed hides the rest of the page, as in a browser.
    expect(htmlToText('<p>kept</p><script>var x = 1; <p>hidden</p>')).toBe('kept');
    expect(stripDropped('a<scripty>b</scripty>c')).toBe('a<scripty>b</scripty>c');
  });
});
