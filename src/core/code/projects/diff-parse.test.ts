import { expect, it } from 'vitest';
import { summary } from '../../../../test/fixtures/m5-workload';
import { createRedactor } from '../../secrets';
import { parseDiff } from './diff';

const change = {
  path: 'new.ts',
  previousPath: 'old.ts',
  status: 'renamed' as const,
  staged: true,
  added: 0,
  removed: 0,
};
const metadata = {
  path: 'new.ts',
  previousPath: 'old.ts',
  status: 'renamed',
  language: 'typescript',
  binary: false,
  truncated: false,
};
const limit = 1024 * 1024;
const header = '@@ -0,0 +1 @@\n';

it('L20 §5.5: keeps rename metadata, hunk offsets and missing-final-newline markers out of line counts', () => {
  const patch = [
    'diff --git a/old.ts b/new.ts',
    '--- a/old.ts',
    '+++ b/new.ts',
    '@@ -7,2 +4,2 @@ first',
    ' same',
    '-previous',
    '+next',
    '@@ -13 +10 @@ second',
    '-old',
    '\\ No newline at end of file',
    '+new',
  ].join('\n');
  expect(parseDiff(change, patch)).toEqual({
    ...metadata,
    added: 2,
    removed: 2,
    hunks: [
      {
        header: '@@ -7,2 +4,2 @@ first',
        lines: [
          { kind: 'context', oldNumber: 7, newNumber: 4, content: 'same' },
          { kind: 'del', oldNumber: 8, content: 'previous' },
          { kind: 'add', newNumber: 5, content: 'next' },
        ],
      },
      {
        header: '@@ -13 +10 @@ second',
        lines: [
          { kind: 'del', oldNumber: 13, content: 'old' },
          { kind: 'add', newNumber: 10, content: 'new' },
        ],
      },
    ],
  });
});

it('L20 §5.5: keeps empty patches and binary overrides distinct even after a text cutoff', () => {
  const empty = { ...metadata, added: 0, removed: 0, hunks: [] };
  expect(parseDiff(change, '')).toEqual(empty);
  for (const marker of ['Binary files a and b differ', 'GIT binary patch']) {
    expect(parseDiff(change, header + '+line\n'.repeat(5001) + marker)).toEqual({
      ...empty,
      binary: true,
    });
    expect(parseDiff(change, header + '+' + marker)).toMatchObject({ binary: false, added: 1 });
  }
});

it('L20 §5.5: counts bytes at exactly 1 MiB and drops an entire line one byte over', () => {
  const first = header + '+keep\n+';
  const fill = 'x'.repeat(limit - Buffer.byteLength(first + '界\n'));
  const exact = first + fill + '界\n';
  expect(Buffer.byteLength(exact)).toBe(limit);
  const fit = parseDiff(change, exact);
  expect(fit.truncated).toBe(false);
  expect(fit.added).toBe(2);
  expect(fit.hunks[0]?.lines.at(-1)?.content.endsWith('界')).toBe(true);
  const over = parseDiff(change, first + fill + 'x界\n');
  expect(over).toMatchObject({ added: 1, truncated: true });
  expect(over.hunks[0]?.lines).toEqual([{ kind: 'add', newNumber: 1, content: 'keep' }]);
});

it('L20 §5.5: charges additions and deletions together without counting context', () => {
  const exact = '@@ -1,2501 +1,2501 @@\n shared\n' + '-a\n+b\n'.repeat(2500);
  expect(parseDiff(change, exact)).toMatchObject({ added: 2500, removed: 2500, truncated: false });
  const overflow = parseDiff(change, exact + '+extra\n');
  expect(overflow.truncated).toBe(true);
  expect(overflow.hunks[0]?.lines).toHaveLength(5001);
  expect(overflow.hunks[0]?.lines.at(-1)?.newNumber).toBe(2501);
});

it.runIf(process.env['KODA_PROJECT_BENCH'] === 'local')(
  'L20 §8: isolate full redaction and parsing of a 1 MiB patch',
  async ({ annotate }) => {
    const redactor = createRedactor();
    redactor.prime(
      'fixture',
      Array.from({ length: 100 }, (_, i) => 'synthetic-only-' + i),
    );
    const prefix = '@@ -0,0 +1,1024 @@\n+';
    const body = ('+' + 'a'.repeat(1022) + '\n').repeat(1023);
    const patch = prefix + 'b'.repeat(limit - body.length - prefix.length - 1) + '\n' + body;
    expect(Buffer.byteLength(patch)).toBe(limit);
    const redactMs: number[] = [],
      parseMs: number[] = [];
    for (let i = 0; i <= 20; i++) {
      const start = performance.now();
      const safe = redactor.redact(patch);
      const middle = performance.now();
      const parsed = parseDiff(change, safe.text);
      parseMs.push(performance.now() - middle);
      redactMs.push(middle - start);
      expect(safe.hits).toBe(0);
      expect(parsed.added).toBe(1024);
      expect(parsed.truncated).toBe(false);
    }
    await annotate(
      JSON.stringify({
        redact: summary(redactMs),
        parse: summary(parseMs),
        redactMs,
        parseMs,
      }),
    );
  },
);
