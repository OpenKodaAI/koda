import { describe, expect, it } from 'vitest';
import type { DiffHunk, DiffLine } from '@/domain';
import {
  hunkWordHighlights,
  parseHunkHeader,
  segmentLine,
  toSplitRows,
  tokenizeWords,
  wordDiff,
} from './diff-model';

const ctx = (content: string): DiffLine => ({ kind: 'context', content });
const del = (content: string): DiffLine => ({ kind: 'del', content });
const add = (content: string): DiffLine => ({ kind: 'add', content });
const hunk = (lines: DiffLine[]): DiffHunk => ({ header: '@@ -1,1 +1,1 @@', lines });

const sides = (h: DiffHunk) =>
  toSplitRows(h).map((row) => [row.left?.content ?? null, row.right?.content ?? null]);

describe('toSplitRows', () => {
  it('puts context lines on both sides', () => {
    const rows = toSplitRows(hunk([ctx('a'), ctx('b')]));
    expect(rows).toHaveLength(2);
    expect(rows[0]).toMatchObject({ leftIndex: 0, rightIndex: 0 });
    expect(rows[1]!.left).toBe(rows[1]!.right);
  });

  it('pairs the i-th deletion with the i-th addition', () => {
    expect(sides(hunk([ctx('a'), del('b1'), del('b2'), add('B1'), add('B2'), ctx('c')]))).toEqual([
      ['a', 'a'],
      ['b1', 'B1'],
      ['b2', 'B2'],
      ['c', 'c'],
    ]);
  });

  it('pads the shorter side with blanks', () => {
    expect(sides(hunk([del('x'), add('X'), add('Y'), add('Z')]))).toEqual([
      ['x', 'X'],
      [null, 'Y'],
      [null, 'Z'],
    ]);
    expect(sides(hunk([del('x'), del('y'), add('X')]))).toEqual([
      ['x', 'X'],
      ['y', null],
    ]);
  });

  it('starts a new block when a deletion follows additions', () => {
    expect(sides(hunk([del('a'), add('A'), del('b'), add('B')]))).toEqual([
      ['a', 'A'],
      ['b', 'B'],
    ]);
  });

  it('keeps the original line indexes for notes and highlights', () => {
    const rows = toSplitRows(hunk([ctx('a'), del('b'), add('B'), add('C')]));
    expect(rows.map((row) => [row.leftIndex, row.rightIndex])).toEqual([
      [0, 0],
      [1, 2],
      [undefined, 3],
    ]);
  });

  it('handles a pure addition hunk', () => {
    expect(sides(hunk([add('1'), add('2')]))).toEqual([
      [null, '1'],
      [null, '2'],
    ]);
  });
});

describe('tokenizeWords', () => {
  it('splits words, whitespace and punctuation', () => {
    expect(tokenizeWords('const a = f(b);')).toEqual([
      'const',
      ' ',
      'a',
      ' ',
      '=',
      ' ',
      'f',
      '(',
      'b',
      ')',
      ';',
    ]);
  });
});

describe('wordDiff', () => {
  it('marks only the changed word on each side', () => {
    const result = wordDiff('const limit = 10;', 'const limit = 25;');
    expect(result).not.toBeNull();
    const oldText = 'const limit = 10;';
    const newText = 'const limit = 25;';
    expect(result!.old.map((r) => oldText.slice(r.start, r.end))).toEqual(['10']);
    expect(result!.new.map((r) => newText.slice(r.start, r.end))).toEqual(['25']);
  });

  it('merges adjacent changed tokens into one range', () => {
    const oldText = 'return a + b;';
    const newText = 'return sum(a, b);';
    const result = wordDiff(oldText, newText)!;
    for (const range of result.new) expect(range.end).toBeGreaterThan(range.start);
    const changed = result.new.map((r) => newText.slice(r.start, r.end)).join('|');
    expect(changed).toContain('sum(');
  });

  it('returns no ranges for identical lines', () => {
    expect(wordDiff('same line', 'same line')).toEqual({ old: [], new: [] });
  });

  it('gives up on rewritten lines', () => {
    expect(wordDiff('import x from "y";', 'export default function App() {}')).toBeNull();
  });
});

describe('hunkWordHighlights', () => {
  it('highlights paired lines and skips unpaired ones', () => {
    const map = hunkWordHighlights(
      hunk([ctx('x'), del('const port = 3000;'), add('const port = 5173;'), add('extra line')]),
    );
    expect(map.has(1)).toBe(true);
    expect(map.has(2)).toBe(true);
    expect(map.has(3)).toBe(false);
    expect(map.has(0)).toBe(false);
  });
});

describe('segmentLine', () => {
  it('cuts syntax tokens at changed-range boundaries', () => {
    const segments = segmentLine(
      [
        { content: 'const ', color: 'k' },
        { content: 'limit = 10', color: 'v' },
      ],
      [{ start: 14, end: 16 }],
    );
    expect(segments).toEqual([
      { text: 'const ', color: 'k', changed: false },
      { text: 'limit = ', color: 'v', changed: false },
      { text: '10', color: 'v', changed: true },
    ]);
  });

  it('passes tokens through when there are no ranges', () => {
    expect(segmentLine([{ content: 'abc' }])).toEqual([{ text: 'abc', changed: false }]);
  });
});

describe('parseHunkHeader', () => {
  it('reads start lines and trailing context', () => {
    expect(parseHunkHeader('@@ -8,7 +17,9 @@ export const addressSchema')).toEqual({
      oldStart: 8,
      newStart: 17,
      context: 'export const addressSchema',
    });
  });

  it('accepts headers without counts and rejects garbage', () => {
    expect(parseHunkHeader('@@ -1 +1 @@')).toMatchObject({ oldStart: 1, newStart: 1 });
    expect(parseHunkHeader('nope')).toEqual({ oldStart: 0, newStart: 0, context: '' });
  });
});
