import type Database from 'better-sqlite3';
import { Buffer } from 'node:buffer';
import { KodaError } from '../kernel';
import type { CoveredEntry, CoveredValue, Row } from './row-mac/types';

/**
 * The covered-row registry (L03 §5.14, core4#3): `COVERED_ROWS` is the single list of tables
 * whose rows only widen access. Each owner registers its entry (wired in `core/api/compose/`);
 * `import.sanitize`, the restore, the sealing steps and the load-time verification iterate it.
 * A static test fails when a table with a `mac` or `perm_mac` column is not registered.
 */

export interface CoveredRows {
  /** Adds an owner's entry; fails `core.internal` on a duplicate table or a malformed entry. */
  register(entry: CoveredEntry): void;
  get(table: string): CoveredEntry | undefined;
  /** Every entry in registration order (`guardrail_state` included). */
  entries(): readonly CoveredEntry[];
  /** Every entry except the `guardrail_state` holder. */
  rowEntries(): readonly CoveredEntry[];
}

export function createCoveredRows(): CoveredRows {
  const byTable = new Map<string, CoveredEntry>();
  return {
    register(entry) {
      if (byTable.has(entry.table)) {
        throw new KodaError('core.internal', { detail: `covered table twice: ${entry.table}` });
      }
      const problem = entryProblem(entry);
      if (problem) throw new KodaError('core.internal', { detail: problem });
      byTable.set(entry.table, entry);
    },
    get: (table) => byTable.get(table),
    entries: () => [...byTable.values()],
    rowEntries: () => [...byTable.values()].filter((e) => e.role !== 'state'),
  };
}

/** Why an entry cannot be used, or `null` (L03 AC 38: defaults and a sanitize action). */
export function entryProblem(entry: CoveredEntry): string | null {
  if (entry.key.length !== 1) return `${entry.table}: one key column expected`;
  if (entry.columns.length === 0) return `${entry.table}: no covered column`;
  if (entry.kind === 'default' && !entry.defaults && !entry.defaultFor) {
    return `${entry.table}: a default table needs defaults`;
  }
  if (typeof entry.sanitize !== 'function') return `${entry.table}: no sanitize action`;
  return null;
}

/** The column that holds the row's MAC. */
export function macColumnOf(entry: CoveredEntry): string {
  return entry.macColumn ?? 'mac';
}

/** The row key as stored in `row_versions` and `guardrail_narrowings.row_key`. */
export function keyOf(entry: CoveredEntry, row: Row): string {
  const column = entry.key[0] ?? '';
  return String(row[column] ?? '');
}

/** The canonical bytes of a row: its covered values in the registered order (L03 §5.14 "MAC"). */
export function canonicalRow(entry: CoveredEntry, row: Row): Buffer {
  return Buffer.from(JSON.stringify(entry.columns.map((c) => row[c] ?? null)), 'utf8');
}

/** The compiled default of a row (`default` kind). */
export function defaultOf(entry: CoveredEntry, row: Row): Row {
  return entry.defaultFor ? entry.defaultFor(row) : { ...(entry.defaults as Row) };
}

/** The value that allows less, by the entry's (or the row key's) order. */
export function narrowerOf(
  entry: CoveredEntry,
  key: string,
  column: string,
  a: CoveredValue,
  b: CoveredValue,
): CoveredValue {
  return entry.narrowerAt ? entry.narrowerAt(key, column, a, b) : entry.narrower(column, a, b);
}

/** True when `row` allows more than the reset would leave (a grant other than an `ask` rule). */
export function isWider(entry: CoveredEntry, row: Row): boolean {
  const { row: reset } = entry.sanitize(row);
  if (reset === null) return true;
  return entry.columns.some((c) => (reset[c] ?? null) !== (row[c] ?? null));
}

/** The select list of a covered row: stored columns, derived values (`as` their name). */
export function selectList(entry: CoveredEntry, columns: readonly string[]): string {
  return columns
    .map((c) => {
      const derived = entry.derived?.[c];
      return derived ? `(${derived.select}) as ${c}` : `t.${c}`;
    })
    .join(', ');
}

/** Every derived covered value of `entry`, as extra select items (empty when none). */
export function derivedSelect(entry: CoveredEntry): string {
  const names = Object.keys(entry.derived ?? {});
  return names.length === 0 ? '' : `, ${selectList(entry, names)}`;
}

/** Reads every covered row of `entry`, with its key, context columns and MAC (`__mac`). */
export function readCoveredRows(
  conn: Database.Database,
  entry: CoveredEntry,
  keys?: readonly string[],
): (Row & { __mac: string })[] {
  const columns = [...new Set([...entry.key, ...entry.columns, ...(entry.context ?? [])])];
  const filters = entry.where ? [`(${entry.where})`] : [];
  if (keys) filters.push(`t.${entry.key[0]} in (select value from json_each(?))`);
  const sql = `select ${selectList(entry, columns)}, t.${macColumnOf(entry)} as __mac from ${
    entry.table
  } t${filters.length ? ` where ${filters.join(' and ')}` : ''}`;
  return conn.prepare(sql).all(...(keys ? [JSON.stringify(keys)] : [])) as (Row & {
    __mac: string;
  })[];
}

/** Tables of the schema that carry a `mac` or `perm_mac` column (L03 AC 38 static test). */
export function tablesWithMac(conn: Database.Database): string[] {
  const tables = conn
    .prepare("select name from sqlite_schema where type = 'table' and name not like 'sqlite_%'")
    .pluck()
    .all() as string[];
  return tables
    .filter((t) =>
      (conn.prepare(`select name from pragma_table_info(?)`).pluck().all(t) as string[]).some(
        (c) => c === 'mac' || c === 'perm_mac',
      ),
    )
    .sort();
}
