import { globSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { expect, it } from 'vitest';
import { countTokens, decode, encode } from './o200k';
import { onDemand } from './on-demand';

/** What a start does not need. Each of them took 20 to 140 ms to load. */
const LATE = [
  'gpt-tokenizer',
  'turndown',
  'fast-xml-parser',
  'octokit',
  '@octokit/',
  '@gitbeaker/',
  '@agentclientprotocol/sdk',
];

it('R5501: no file of the Core loads a package at the start that only some work needs', () => {
  const core = join(import.meta.dirname, '..');
  const early: string[] = [];
  for (const file of globSync('**/*.ts', { cwd: core })) {
    if (/\.test\.ts$|testing/.test(file)) continue;
    const text = readFileSync(join(core, file), 'utf8');
    for (const [line, name = ''] of text.matchAll(
      /^(?:import|export)\s(?!type\b)[^;]*?from '([^']+)'/gm,
    ))
      if (LATE.some((late) => name === late || name.startsWith(late.replace(/\/?$/, '/'))))
        early.push(file + ': ' + line);
  }
  expect(early).toEqual([]);
});

it('loads a package once, with the first call', () => {
  const path = onDemand<{ join: typeof join }>('node:path');
  expect(path()).toBe(path());
  expect(path().join('a', 'b')).toBe(join('a', 'b'));
});

it('counts as the package does', () => {
  expect(decode(encode('A small sentence.'))).toBe('A small sentence.');
  expect(countTokens('A small sentence.')).toBe(encode('A small sentence.').length);
});
