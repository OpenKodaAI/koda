import type { DiffHunk, DiffLine } from '@/domain';

/** A half-open character range `[start, end)` inside one line. */
export interface WordRange {
  start: number;
  end: number;
}

/** One row of the side-by-side view: old line on the left, new line on the right. */
export interface SplitRow {
  /** Index of the left/right line inside `hunk.lines` (for notes and word highlights). */
  leftIndex?: number;
  rightIndex?: number;
  left?: DiffLine;
  right?: DiffLine;
}

/** Splits a line into words, runs of whitespace and single punctuation characters. */
export function tokenizeWords(text: string): string[] {
  return text.match(/[A-Za-z0-9_$]+|\s+|[^A-Za-z0-9_$\s]/g) ?? [];
}

/** Below this share of unchanged characters two lines count as rewritten, not edited. */
const MIN_SIMILARITY = 0.35;

/**
 * Word-level difference between an old and a new line. Returns the changed ranges on each side,
 * or `null` when the lines have too little in common for word highlights to help.
 */
export function wordDiff(
  oldText: string,
  newText: string,
): { old: WordRange[]; new: WordRange[] } | null {
  const a = tokenizeWords(oldText);
  const b = tokenizeWords(newText);
  // LCS table over tokens (lines are short, so O(n·m) is fine).
  const table: number[][] = Array.from({ length: a.length + 1 }, () =>
    new Array<number>(b.length + 1).fill(0),
  );
  for (let i = a.length - 1; i >= 0; i--) {
    for (let j = b.length - 1; j >= 0; j--) {
      table[i]![j] =
        a[i] === b[j] ? table[i + 1]![j + 1]! + 1 : Math.max(table[i + 1]![j]!, table[i]![j + 1]!);
    }
  }

  const oldKeep = new Array<boolean>(a.length).fill(false);
  const newKeep = new Array<boolean>(b.length).fill(false);
  let i = 0;
  let j = 0;
  while (i < a.length && j < b.length) {
    if (a[i] === b[j]) {
      oldKeep[i++] = true;
      newKeep[j++] = true;
    } else if (table[i + 1]![j]! >= table[i]![j + 1]!) i++;
    else j++;
  }

  const kept = a.reduce((total, token, index) => total + (oldKeep[index] ? token.length : 0), 0);
  const longest = Math.max(oldText.length, newText.length);
  if (longest === 0 || kept / longest < MIN_SIMILARITY) return null;

  return { old: toRanges(a, oldKeep), new: toRanges(b, newKeep) };
}

/** Merges consecutive changed tokens into character ranges. Whitespace-only gaps are bridged. */
function toRanges(tokens: string[], keep: boolean[]): WordRange[] {
  const ranges: WordRange[] = [];
  let offset = 0;
  tokens.forEach((token, index) => {
    const start = offset;
    offset += token.length;
    if (keep[index]) return;
    const last = ranges[ranges.length - 1];
    if (last && last.end === start) last.end = offset;
    else ranges.push({ start, end: offset });
  });
  return ranges.filter((range) => range.end > range.start);
}

/**
 * Word highlights for every changed line of a hunk, keyed by line index. Deleted and added lines
 * are paired in order inside each run of changes (`-a -b +a' +b'` pairs a↔a', b↔b').
 */
export function hunkWordHighlights(hunk: DiffHunk): Map<number, WordRange[]> {
  const result = new Map<number, WordRange[]>();
  for (const block of changeBlocks(hunk.lines)) {
    const pairs = Math.min(block.dels.length, block.adds.length);
    for (let k = 0; k < pairs; k++) {
      const del = block.dels[k]!;
      const add = block.adds[k]!;
      const diff = wordDiff(hunk.lines[del]!.content, hunk.lines[add]!.content);
      if (!diff) continue;
      result.set(del, diff.old);
      result.set(add, diff.new);
    }
  }
  return result;
}

interface ChangeBlock {
  dels: number[];
  adds: number[];
}

/** Runs of consecutive del/add lines, as indexes into `lines`. */
function changeBlocks(lines: DiffLine[]): ChangeBlock[] {
  const blocks: ChangeBlock[] = [];
  let current: ChangeBlock | null = null;
  lines.forEach((line, index) => {
    if (line.kind === 'context') {
      current = null;
      return;
    }
    if (!current || (line.kind === 'del' && current.adds.length > 0)) {
      current = { dels: [], adds: [] };
      blocks.push(current);
    }
    (line.kind === 'del' ? current.dels : current.adds).push(index);
  });
  return blocks;
}

/**
 * Aligns a hunk for the split view: context lines sit on both sides; inside each run of changes,
 * the i-th deletion faces the i-th addition and the longer side continues against blanks.
 */
export function toSplitRows(hunk: DiffHunk): SplitRow[] {
  const rows: SplitRow[] = [];
  let dels: number[] = [];
  let adds: number[] = [];

  const flush = () => {
    const count = Math.max(dels.length, adds.length);
    for (let k = 0; k < count; k++) {
      const leftIndex = dels[k];
      const rightIndex = adds[k];
      rows.push({
        leftIndex,
        rightIndex,
        left: leftIndex === undefined ? undefined : hunk.lines[leftIndex],
        right: rightIndex === undefined ? undefined : hunk.lines[rightIndex],
      });
    }
    dels = [];
    adds = [];
  };

  hunk.lines.forEach((line, index) => {
    if (line.kind === 'context') {
      flush();
      rows.push({ leftIndex: index, rightIndex: index, left: line, right: line });
    } else if (line.kind === 'del') {
      if (adds.length > 0) flush();
      dels.push(index);
    } else {
      adds.push(index);
    }
  });
  flush();
  return rows;
}

/** A styled piece of a line: syntax color plus whether it lies in a changed word range. */
export interface LineSegment {
  text: string;
  color?: string;
  changed: boolean;
}

/** Cuts syntax tokens at word-range boundaries so both stylings can be applied at once. */
export function segmentLine(
  tokens: { content: string; color?: string }[],
  ranges: WordRange[] = [],
): LineSegment[] {
  const segments: LineSegment[] = [];
  const cuts = new Set<number>();
  for (const range of ranges) {
    cuts.add(range.start);
    cuts.add(range.end);
  }
  const isChanged = (offset: number) =>
    ranges.some((range) => offset >= range.start && offset < range.end);

  let offset = 0;
  for (const token of tokens) {
    let piece = '';
    let pieceStart = offset;
    for (let k = 0; k < token.content.length; k++) {
      const at = offset + k;
      if (cuts.has(at) && piece) {
        segments.push({ text: piece, color: token.color, changed: isChanged(pieceStart) });
        piece = '';
        pieceStart = at;
      }
      piece += token.content[k];
    }
    if (piece) segments.push({ text: piece, color: token.color, changed: isChanged(pieceStart) });
    offset += token.content.length;
  }
  return segments;
}

/** Parses the starting line numbers out of a `@@ -a,b +c,d @@` header. */
export function parseHunkHeader(header: string): {
  oldStart: number;
  newStart: number;
  context: string;
} {
  const match = /^@@ -(\d+)(?:,\d+)? \+(\d+)(?:,\d+)? @@ ?(.*)$/.exec(header);
  if (!match) return { oldStart: 0, newStart: 0, context: '' };
  return { oldStart: Number(match[1]), newStart: Number(match[2]), context: match[3] ?? '' };
}
