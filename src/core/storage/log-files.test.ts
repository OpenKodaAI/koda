import { readdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { expect, it, onTestFinished } from 'vitest';
import { tempDir } from '../kernel/testing';
import { pruneLogs } from './log-files';

const NOW = Date.UTC(2027, 0, 20, 12);

function folder(files: Record<string, number>) {
  const { path, cleanup } = tempDir('koda-logs-');
  onTestFinished(cleanup);
  for (const [name, bytes] of Object.entries(files))
    writeFileSync(join(path, name), Buffer.alloc(bytes));
  return { path, left: () => readdirSync(path).sort() };
}

it('L02 §5.7: the logs of the Core stay for 14 days', () => {
  const { path, left } = folder({
    'core-2027-01-05.jsonl': 1,
    'core-2027-01-06.jsonl': 1,
    'core-2027-01-20.jsonl': 1,
    'main.log': 1,
  });
  expect(pruneLogs(path, NOW)).toBe(1);
  expect(left()).toEqual(['core-2027-01-06.jsonl', 'core-2027-01-20.jsonl', 'main.log']);
});

it('L02 §5.7: the oldest logs go first when all of them take too much; today’s stays', () => {
  const { path, left } = folder({
    'core-2027-01-17.jsonl': 1,
    'core-2027-01-18.jsonl': 40,
    'core-2027-01-19.jsonl': 40,
    'core-2027-01-20.jsonl': 50,
  });
  expect(pruneLogs(path, NOW, { ms: 14 * 86_400_000, bytes: 100 })).toBe(2);
  expect(left()).toEqual(['core-2027-01-19.jsonl', 'core-2027-01-20.jsonl']);
  expect(pruneLogs(path, NOW, { ms: 14 * 86_400_000, bytes: 10 })).toBe(1);
  expect(left()).toEqual(['core-2027-01-20.jsonl']);
});
