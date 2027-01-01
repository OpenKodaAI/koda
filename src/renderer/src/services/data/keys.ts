import type { ProcedurePath } from '../procedures';

/**
 * JSON with object keys sorted and `undefined` dropped (L30 §2.1), so `{ a, b }` and `{ b, a }`
 * name the same cache entry.
 */
export function stableJson(value: unknown): string {
  return JSON.stringify(normalise(value)) ?? 'null';
}

function normalise(value: unknown): unknown {
  if (Array.isArray(value))
    return value.map((item) => (item === undefined ? null : normalise(item)));
  if (typeof value !== 'object' || value === null) return value;
  const out: Record<string, unknown> = {};
  for (const key of Object.keys(value).sort()) {
    const item = (value as Record<string, unknown>)[key];
    if (item !== undefined) out[key] = normalise(item);
  }
  return out;
}

/** Cache key of a query: `path + '\u0000' + stableJson(input)` (L30 §2.1). */
export function queryKey(path: ProcedurePath, input: unknown): string {
  return `${path}\u0000${stableJson(input ?? {})}`;
}
