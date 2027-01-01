import { readFileSync } from 'node:fs';
import { expect, it } from 'vitest';
import * as z from 'zod';
import { NOTICE_KEYS, noticeText } from './notices';
import { plainText, splitText, telegramHtml, whatsappText } from './text';

it('L18 AC 60: every part is within the limit, and nothing but white space is lost', () => {
  const words = Array.from({ length: 700 }, (_, i) => `word${String(i)}`).join(' ');
  for (const text of [words, words.replaceAll(' ', '\n'), 'x'.repeat(5_000), '🦊'.repeat(1_500)]) {
    const parts = splitText(text, 1_000);
    for (const part of parts) {
      expect(part.length).toBeLessThanOrEqual(1_000);
      // A cut inside a character would leave half of it.
      expect(part).not.toMatch(/\p{Cs}/u);
    }
    expect(parts.join('').replace(/\s/g, '')).toBe(text.replace(/\s/g, ''));
  }
  expect(splitText('short', 1_000)).toEqual(['short']);
  expect(splitText('  \n ', 1_000)).toEqual([]);
});

it('L18 AC 60: a code block that is cut is closed, and opened again in the next part', () => {
  const code = Array.from({ length: 200 }, (_, i) => `line ${String(i)}`).join('\n');
  const parts = splitText(`Look:\n\`\`\`ts\n${code}\n\`\`\``, 500);
  expect(parts.length).toBeGreaterThan(2);
  for (const part of parts) {
    expect(part.length).toBeLessThanOrEqual(500);
    expect(part.match(/^```/gm)).toHaveLength(2);
  }
  for (const part of parts.slice(1)) expect(part.startsWith('```ts\n')).toBe(true);
});

it('L18 AC 60: Telegram gets its own marks, and the words of the model are never tags', () => {
  expect(telegramHtml('**Yes** & <b>no</b> `a<b`')).toBe(
    '<b>Yes</b> &amp; &lt;b&gt;no&lt;/b&gt; <code>a&lt;b</code>',
  );
  expect(telegramHtml('```js\n**raw** <x>\n```')).toBe('<pre>**raw** &lt;x&gt;</pre>');
  // A link shows where it goes.
  expect(telegramHtml('[bank](https://example.org/x)')).toBe('bank (https://example.org/x)');
  expect(whatsappText('# Title\n**Yes** ~~no~~')).toBe('*Title*\n*Yes* ~no~');
  expect(plainText('**Yes** `**code**`')).toBe('Yes `**code**`');
});

const Locale = z.object({ bridge: z.record(z.string(), z.string()) });
it.each(['en', 'pt-BR'] as const)(
  'R4302: what the Core says in a chat is the text of %s',
  (locale) => {
    const file = new URL(
      `../../../renderer/src/shared/i18n/locales/${locale}.json`,
      import.meta.url,
    );
    const { bridge } = Locale.parse(JSON.parse(readFileSync(file, 'utf8')));
    for (const key of NOTICE_KEYS) expect(noticeText(locale, key)).toBe(bridge[key]);
    // A name that looks like a placeholder stays what it is.
    expect(noticeText('en', 'paired', { agent: '{{agent}}' })).toContain('{{agent}}');
  },
);
