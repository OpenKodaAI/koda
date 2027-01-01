import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { expect, it } from 'vitest';

/** The table of L28 §5.10 and the files of this folder say the same. */

const SPEC = 'docs/spec/logic/L28-testing-quality.md';
const FOLDER = 'test/property';

/** The rows of the table: the file of a parser, and the word that its titles begin with. */
function listed(): { file: string; word: string }[] {
  const text = readFileSync(SPEC, 'utf8').replaceAll('\r\n', '\n');
  const [, section = ''] = text.split('\n### 5.10 ');
  return [...section.matchAll(/\| `([a-z-]+\.test\.ts)` +\| `([^`]+)` +\|/g)].map(
    ([, file = '', word = '']) => ({ file, word }),
  );
}
/** The titles of a file whose test holds a property. */
function properties(file: string): string[] {
  const text = readFileSync(join(FOLDER, file), 'utf8').replaceAll('\r\n', '\n');
  return text
    .split(/\nit(?=[.(])/)
    .slice(1)
    .filter((test) => /\bawait holds\(/.test(test))
    .map((test) => /'([^'\n]+)',\s*(?:async )?\(/.exec(test)?.[1] ?? '');
}

it('L28 AC 15: every parser of the list has a property test, and every property test is of the list', () => {
  const rows = listed();
  expect(rows.length).toBeGreaterThan(10);
  const files = readdirSync(FOLDER).filter((name) => name.endsWith('.test.ts'));
  for (const { file, word } of rows) {
    expect(files, word).toContain(file);
    expect(
      properties(file).filter((title) => title.startsWith(word)),
      word,
    ).not.toEqual([]);
  }
  for (const file of files.filter((name) => name !== 'parsers.test.ts')) {
    const words = rows.filter((row) => row.file === file).map(({ word }) => word);
    for (const title of properties(file))
      expect(
        words.some((word) => title.startsWith(word)),
        title,
      ).toBe(true);
  }
});
