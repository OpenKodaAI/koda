import { it, expect } from 'vitest';
import { testKernel } from '../kernel/testing';
import { createIngestWorker } from './worker';
import { chunks } from './chunks';

it('L13 AC 1: structure-aware chunks retain headings, fences, rows and overlapping prose', async ({
  onTestFinished,
}) => {
  const worker = createIngestWorker(testKernel().clock);
  onTestFinished(() => worker.close());
  const prose = 'Postal address for this customer. '.repeat(510);
  const body = ['# Root', '## Child', prose, '~~~ts', 'const x = 42;', '~~~'].join('\n');
  const result = await worker.chunk(body, 'title', 'markdown');
  expect(result.length).toBeGreaterThan(4);
  expect(result.every((r) => r.headingPath === 'Root › Child' && r.tokens <= 800)).toBe(true);
  expect(result.slice(0, -1).every((r) => r.tokens >= 400)).toBe(true);
  expect(result.flatMap((r) => r.text.match(/~~~/g) ?? [])).toHaveLength(2);
  expect(result.some((r) => r.text.includes('~~~ts\nconst x = 42;\n~~~'))).toBe(true);
  const csv = await worker.chunk('a,b\n1,"two, too"\n', 'Costs', 'csv');
  expect(csv[0]?.text).toContain('| 1 | two, too |');
  const code = chunks('const x = 1;\n\n'.repeat(400), 'a.ts', 'code', 'ts');
  expect(
    code.every((c) => c.tokens <= 800 && c.text.startsWith('~~~ts') && c.text.endsWith('~~~')),
  ).toBe(true);
});
