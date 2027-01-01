import type { CoveredEntry, CoveredResetAction, CoveredValue, Row } from '../types';

/**
 * Builders for registry entries (L03 §5.14 "Covered-row registry"): a `default` entry's reset is
 * the column-wise narrower of found and default; a `grant` entry's reset deletes the row unless
 * `keep` says it can only narrow (an `ask` rule).
 */

type Narrower = (column: string, a: CoveredValue, b: CoveredValue) => CoveredValue;

type Base = Omit<CoveredEntry, 'kind' | 'sanitize' | 'narrower'> & { narrower: Narrower };

/** Narrower by an order from narrowest to widest; an unknown value counts as the widest. */
export function byOrder(order: readonly CoveredValue[]) {
  const rank = (v: CoveredValue) => {
    const i = order.indexOf(v);
    return i < 0 ? order.length : i;
  };
  return (a: CoveredValue, b: CoveredValue): CoveredValue => (rank(b) < rank(a) ? b : a);
}

/** A finite number, or the JSON text of one (`settings` values); anything else is `NaN`. */
function numeric(v: CoveredValue): number {
  if (typeof v === 'number') return Number.isFinite(v) ? v : Number.NaN;
  if (typeof v !== 'string' || !/^-?\d+(\.\d+)?$/.test(v)) return Number.NaN;
  return Number(v);
}

/**
 * A lower number allows less; `null` means unlimited (the widest). A value that is not a number
 * never wins (adv-m3 tools #1: an overlay row cannot put a malformed value into a signed row).
 */
export function lowerNumber(a: CoveredValue, b: CoveredValue): CoveredValue {
  const nb = numeric(b);
  if (b !== null && Number.isNaN(nb)) return a;
  if (a === null) return b;
  if (b === null) return a;
  const na = numeric(a);
  return Number.isNaN(na) || nb < na ? b : a;
}

export function higherNumber(a: CoveredValue, b: CoveredValue): CoveredValue {
  const nb = numeric(b);
  if (b !== null && Number.isNaN(nb)) return a;
  if (a === null) return b;
  if (b === null) return a;
  const na = numeric(a);
  return Number.isNaN(na) || nb > na ? b : a;
}

/** A JSON array of grants: the narrower is the intersection (elements compared as JSON). */
export function fewerEntries(a: CoveredValue, b: CoveredValue): CoveredValue {
  const parse = (v: CoveredValue): unknown[] => {
    try {
      const parsed: unknown = typeof v === 'string' ? JSON.parse(v) : [];
      return Array.isArray(parsed) ? parsed : [];
    } catch {
      return [];
    }
  };
  const inB = new Set(parse(b).map((x) => JSON.stringify(x)));
  const kept = parse(a).filter((x) => inB.has(JSON.stringify(x)));
  const result = JSON.stringify(kept);
  return result === a ? a : result === b ? b : result;
}

export function narrowRow(entry: CoveredEntry, found: Row, dflt: Row): Row {
  const key = String(found[entry.key[0] ?? ''] ?? '');
  const row: Row = { ...found };
  for (const column of entry.columns) {
    const a = found[column] ?? null;
    const b = dflt[column] ?? null;
    row[column] = entry.narrowerAt
      ? entry.narrowerAt(key, column, a, b)
      : entry.narrower(column, a, b);
  }
  return row;
}

function sameCovered(entry: CoveredEntry, a: Row, b: Row): boolean {
  return entry.columns.every((c) => (a[c] ?? null) === (b[c] ?? null));
}

/**
 * Never discard a verified restriction when signing a reset. The reference comes first so it
 * wins ties (including scope identity and a union exceeding a set's size limit). Narrow before
 * sanitize: a target reset to its default may otherwise be represented by an absent row.
 */
export function resetRow(entry: CoveredEntry, found: Row, known?: Row) {
  if (!known || entry.kind !== 'default') return entry.sanitize(found);
  const original = { ...found, ...known };
  const changedScope = entry.scopeOf && entry.scopeOf(found) !== entry.scopeOf(original);
  const safe = changedScope ? original : narrowRow(entry, original, found);
  const reset = entry.sanitize(safe);
  if (reset.row === null || sameCovered(entry, found, reset.row)) return reset;
  return { action: 'reset_to_default' as const, row: reset.row };
}

/**
 * A `default` entry. `deleteAtDefault`: an absent row is the default (`unsandboxed_targets`), so
 * a reset that lands on the default deletes the row.
 */
export function defaultEntry(base: Base & { deleteAtDefault?: boolean }): CoveredEntry {
  const { deleteAtDefault, ...rest } = base;
  const entry: CoveredEntry = {
    ...rest,
    kind: 'default',
    ...(deleteAtDefault ? { absentIsDefault: true } : {}),
    sanitize(found) {
      const dflt = entry.defaultFor ? entry.defaultFor(found) : ({ ...entry.defaults } as Row);
      const row = narrowRow(entry, found, dflt);
      const action: CoveredResetAction = sameCovered(entry, row, found)
        ? 'kept_narrower'
        : 'reset_to_default';
      if (deleteAtDefault && sameCovered(entry, row, dflt)) {
        return { action: 'reset_to_default', row: null };
      }
      return { action, row };
    },
  };
  return entry;
}

/** A `grant` entry: deleted at reset unless `keep(row)` (it can only narrow). */
export function grantEntry(base: Base & { keep?(row: Row): boolean }): CoveredEntry {
  const { keep, ...rest } = base;
  return {
    ...rest,
    kind: 'grant',
    sanitize(found) {
      return keep?.(found)
        ? { action: 'kept_narrower', row: { ...found } }
        : { action: 'removed', row: null };
    },
  };
}
