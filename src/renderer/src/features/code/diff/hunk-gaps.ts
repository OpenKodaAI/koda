import type { DiffHunk } from '@/domain';
import { parseHunkHeader } from '../lib/diff-model';

/** Unchanged lines hidden before each hunk (between the previous hunk and this one). */
export function hiddenBefore(hunks: DiffHunk[]): number[] {
  let nextNew = 1;
  return hunks.map((hunk) => {
    const { newStart } = parseHunkHeader(hunk.header);
    const gap = Math.max(0, newStart - nextNew);
    const newLines = hunk.lines.filter((line) => line.kind !== 'del').length;
    nextNew = newStart + newLines;
    return gap;
  });
}
