/** The space between two rows of the transcript (`gap-4`). */
export const ROW_GAP = 16;
/** Rows this far outside the view stay, so a short scroll finds them drawn. */
export const ROW_MARGIN = 500;

export interface RowView {
  /** Where the view begins and ends, in pixels from the start of the first row. */
  top: number;
  bottom: number;
}

/**
 * The rows that nobody can see and how high they are (L27 §5.2 B9): their height is known, they are far from the view, and
 * nothing asks to keep them. A row that was never measured is drawn, because its height has to come
 * from somewhere.
 */
export function farRows(
  keys: readonly string[],
  heights: ReadonlyMap<string, number>,
  view: RowView,
  keep: (key: string) => boolean,
): Map<string, number> {
  const far = new Map<string, number>();
  let y = 0;
  for (const key of keys) {
    const height = heights.get(key);
    const end = y + (height ?? 0);
    const near = end >= view.top - ROW_MARGIN && y <= view.bottom + ROW_MARGIN;
    if (height !== undefined && !near && !keep(key)) far.set(key, height);
    y = end + ROW_GAP;
  }
  return far;
}

export type Slot<T> = { row: T } | { spacer: string; height: number };

/** What is drawn: rows, and one empty block for each run of far ones, as high as they were. */
export function slots<T extends { key: string }>(
  rows: readonly T[],
  far: ReadonlyMap<string, number>,
): Slot<T>[] {
  const result: Slot<T>[] = [];
  let open: { spacer: string; height: number } | undefined;
  for (const row of rows) {
    const height = far.get(row.key);
    if (height === undefined) {
      open = undefined;
      result.push({ row });
      continue;
    }
    if (open) open.height += height + ROW_GAP;
    else result.push((open = { spacer: `far:${row.key}`, height }));
  }
  return result;
}
