import type { ContextCategoryId } from '@koda/contracts/entities/context';

/**
 * Scaling estimates to a reported total (L07 §5.3 "Reported", AC 5): each category gets its share
 * of `total`, rounded by the largest-remainder method so the parts sum exactly to `total` (the same
 * method as the UI's `largestRemainder`, on whole tokens). Ties go to the larger estimate, then to
 * the earlier category, so the split is deterministic.
 */
export function scaleToTotal(
  estimates: Readonly<Partial<Record<ContextCategoryId, number>>>,
  total: number,
): Partial<Record<ContextCategoryId, number>> {
  const entries = (Object.entries(estimates) as [ContextCategoryId, number][]).filter(
    ([, v]) => v > 0,
  );
  const target = Math.max(0, Math.round(total));
  const sum = entries.reduce((acc, [, v]) => acc + v, 0);
  if (entries.length === 0 || sum <= 0) {
    return target > 0 ? { messages: target } : {};
  }
  const raw = entries.map(([id, v], index) => ({ id, v, index, exact: (v / sum) * target }));
  const out = raw.map((r) => ({ ...r, floor: Math.floor(r.exact) }));
  let left = target - out.reduce((acc, r) => acc + r.floor, 0);
  const order = [...out].sort(
    (a, b) => b.exact - b.floor - (a.exact - a.floor) || b.v - a.v || a.index - b.index,
  );
  for (const r of order) {
    if (left <= 0) break;
    r.floor += 1;
    left -= 1;
  }
  const result: Partial<Record<ContextCategoryId, number>> = {};
  for (const r of out) result[r.id] = r.floor;
  return result;
}

/** Applies a calibration ratio to raw counts (rounded per category). */
export function calibrate(
  raw: Readonly<Partial<Record<ContextCategoryId, number>>>,
  ratio: number,
): Partial<Record<ContextCategoryId, number>> {
  const out: Partial<Record<ContextCategoryId, number>> = {};
  for (const [id, v] of Object.entries(raw) as [ContextCategoryId, number][]) {
    out[id] = Math.round(v * ratio);
  }
  return out;
}

export function sumOf(values: Readonly<Partial<Record<ContextCategoryId, number>>>): number {
  return Object.values(values).reduce<number>((acc, v) => acc + (v ?? 0), 0);
}
