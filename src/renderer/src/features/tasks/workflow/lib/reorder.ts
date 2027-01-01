/**
 * Pure helpers for reordering the states of one kind. They return the `beforeId` that
 * `reorderState` expects (`null` = last of its kind), or `undefined` when nothing would change.
 */

/** Index of the row a dragged row lands before, from the rows' vertical midpoints. */
export function dropIndex(midpoints: number[], y: number): number {
  const index = midpoints.findIndex((mid) => y < mid);
  return index === -1 ? midpoints.length : index;
}

/** `beforeId` for dropping `id` at `index` (an index into `ids`, `ids.length` = after the last). */
export function dropTarget(ids: string[], id: string, index: number): string | null | undefined {
  const from = ids.indexOf(id);
  if (from === -1 || index === from || index === from + 1) return undefined;
  return ids[index] ?? null;
}

/** `beforeId` for moving `id` one step up (-1) or down (1). */
export function stepTarget(ids: string[], id: string, step: -1 | 1): string | null | undefined {
  const from = ids.indexOf(id);
  if (from === -1) return undefined;
  if (step === -1) return from > 0 ? ids[from - 1] : undefined;
  return from < ids.length - 1 ? (ids[from + 2] ?? null) : undefined;
}

/** The order after `id` has moved before `beforeId`. */
export function moved(ids: string[], id: string, beforeId: string | null): string[] {
  const rest = ids.filter((other) => other !== id);
  const at = beforeId === null ? rest.length : rest.indexOf(beforeId);
  return [...rest.slice(0, at), id, ...rest.slice(at)];
}
