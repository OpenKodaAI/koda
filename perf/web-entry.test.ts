import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';
import { build } from 'vite';
import { afterAll, expect, it } from 'vitest';
import { tempDir } from '../src/core/kernel/testing';
import { entryFiles } from './entry-files';

const out = tempDir('koda-web-');
afterAll(() => out.cleanup());

/** The library gives each of its classes its name as a text, which no build changes. */
const MARK = '$ZodType';

it('L27 AC 8: the entry chunk of the web build has no zod', async () => {
  const library = dirname(createRequire(import.meta.url).resolve('zod/v4/core'));
  expect(readFileSync(join(library, 'schemas.js'), 'utf8')).toContain(`"${MARK}"`);

  await build({
    configFile: 'vite.web.config.ts',
    logLevel: 'silent',
    build: { outDir: out.path },
  });
  const entry = [...entryFiles(out.path)];
  expect(entry.length).toBeGreaterThan(0);
  const first = entry.map((file) => readFileSync(join(out.path, file), 'utf8'));
  // Something that the first screen draws, so the files are the right ones.
  expect(first.join('')).toContain('statusbar');
  expect(entry.filter((_file, index) => first[index]?.includes(MARK))).toEqual([]);
}, 120_000);
