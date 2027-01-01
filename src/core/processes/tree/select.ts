import type { ProcessSample } from '../tree-ports';

/** At most this many processes in one sample (L22 §5.3). */
export const MAX_TREE = 2_000;

export interface TableRow extends ProcessSample {
  /** Start of the process in the unit of its system. Null: unknown. */
  startedAt: number | null;
}

/**
 * The roots and everything below them. A parent that ended can leave its number to a younger
 * process, so a child older than its parent is not a child.
 */
export function selectTree(rows: readonly TableRow[], roots: readonly number[]): ProcessSample[] {
  const byPid = new Map(rows.map((row) => [row.pid, row]));
  const children = new Map<number, TableRow[]>();
  for (const row of rows) {
    const siblings = children.get(row.parentPid);
    if (siblings) siblings.push(row);
    else children.set(row.parentPid, [row]);
  }
  const found = new Set<TableRow>();
  for (const pid of roots) {
    const root = byPid.get(pid);
    if (root) found.add(root);
  }
  for (const parent of found) {
    if (found.size >= MAX_TREE) break;
    for (const child of children.get(parent.pid) ?? []) {
      const reused =
        parent.startedAt !== null && child.startedAt !== null && child.startedAt < parent.startedAt;
      if (!reused) found.add(child);
    }
  }
  return [...found].slice(0, MAX_TREE).map(({ startedAt: _startedAt, ...sample }) => sample);
}
