import type { DiffLine } from '@/domain';

/** A piece of a diff line; `changed` pieces get the stronger word-level background. */
export interface Segment {
  text: string;
  changed: boolean;
}

/** Splits into words, whitespace runs and single punctuation characters. */
export function tokenize(text: string): string[] {
  return text.match(/\s+|[\p{L}\p{N}_$]+|[^\s\p{L}\p{N}_$]/gu) ?? [];
}

function merge(tokens: { text: string; changed: boolean }[]): Segment[] {
  const out: Segment[] = [];
  for (const token of tokens) {
    const last = out[out.length - 1];
    if (last && last.changed === token.changed) last.text += token.text;
    else out.push({ ...token });
  }
  return out;
}

/** Below this share of unchanged characters the lines are unrelated: no word emphasis. */
const MIN_SIMILARITY = 0.35;

/**
 * Word-level diff of a removed line against its added replacement (LCS over tokens).
 * Returns null when the lines are too different for emphasis to help.
 */
export function wordDiff(before: string, after: string): { del: Segment[]; add: Segment[] } | null {
  const a = tokenize(before);
  const b = tokenize(after);
  const table: number[][] = Array.from({ length: a.length + 1 }, () =>
    new Array<number>(b.length + 1).fill(0),
  );
  for (let i = a.length - 1; i >= 0; i--) {
    for (let j = b.length - 1; j >= 0; j--) {
      table[i]![j] =
        a[i] === b[j] ? table[i + 1]![j + 1]! + 1 : Math.max(table[i + 1]![j]!, table[i]![j + 1]!);
    }
  }

  const del: { text: string; changed: boolean }[] = [];
  const add: { text: string; changed: boolean }[] = [];
  let i = 0;
  let j = 0;
  let same = 0;
  while (i < a.length && j < b.length) {
    if (a[i] === b[j]) {
      del.push({ text: a[i]!, changed: false });
      add.push({ text: b[j]!, changed: false });
      same += a[i]!.trim().length;
      i++;
      j++;
    } else if (table[i + 1]![j]! >= table[i]![j + 1]!) {
      del.push({ text: a[i++]!, changed: true });
    } else {
      add.push({ text: b[j++]!, changed: true });
    }
  }
  while (i < a.length) del.push({ text: a[i++]!, changed: true });
  while (j < b.length) add.push({ text: b[j++]!, changed: true });

  const longest = Math.max(before.replace(/\s/g, '').length, after.replace(/\s/g, '').length);
  if (longest === 0 || same / longest < MIN_SIMILARITY) return null;
  return { del: merge(del), add: merge(add) };
}

/**
 * Word segments for every line of a hunk. Runs of removed lines followed by added lines
 * are paired one-to-one; unpaired or unrelated lines get no segments.
 */
export function hunkSegments(lines: DiffLine[]): (Segment[] | undefined)[] {
  const out: (Segment[] | undefined)[] = new Array(lines.length).fill(undefined);
  let index = 0;
  while (index < lines.length) {
    if (lines[index]!.kind !== 'del') {
      index++;
      continue;
    }
    const delStart = index;
    while (index < lines.length && lines[index]!.kind === 'del') index++;
    const addStart = index;
    while (index < lines.length && lines[index]!.kind === 'add') index++;
    const pairs = Math.min(addStart - delStart, index - addStart);
    for (let k = 0; k < pairs; k++) {
      const diff = wordDiff(lines[delStart + k]!.content, lines[addStart + k]!.content);
      if (!diff) continue;
      out[delStart + k] = diff.del;
      out[addStart + k] = diff.add;
    }
  }
  return out;
}
