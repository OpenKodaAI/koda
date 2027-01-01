import type Database from 'better-sqlite3';
import { macColumnOf } from '../covered-rows';
import type { CoveredEntry, CoveredValue, Row } from './types';

/**
 * Generic statements over a registered table. Table and column names come from the registry
 * (code), never from input; values are bound.
 */

function keyColumn(entry: CoveredEntry): string {
  return entry.key[0] ?? '';
}

/** Sets the covered columns and the MAC of one row. */
export function updateCovered(
  conn: Database.Database,
  entry: CoveredEntry,
  key: string,
  row: Row,
  mac: string,
): number {
  const stored = entry.columns.filter((c) => !entry.derived?.[c]);
  const sets = [...stored.map((c) => `${c} = ?`), `${macColumnOf(entry)} = ?`].join(', ');
  const changes = conn
    .prepare(`update ${entry.table} set ${sets} where ${keyColumn(entry)} = ?`)
    .run(...stored.map((c) => row[c] ?? null), mac, key).changes;
  writeDerived(conn, entry, key, row);
  return changes;
}

/** Writes the derived covered values of a row back to their own table. */
function writeDerived(conn: Database.Database, entry: CoveredEntry, key: string, row: Row) {
  for (const [column, derived] of Object.entries(entry.derived ?? {})) {
    if (column in row) derived.write(conn, key, row[column] ?? null);
  }
}

export function setMac(conn: Database.Database, entry: CoveredEntry, key: string, mac: string) {
  conn
    .prepare(`update ${entry.table} set ${macColumnOf(entry)} = ? where ${keyColumn(entry)} = ?`)
    .run(mac, key);
}

export function deleteCovered(conn: Database.Database, entry: CoveredEntry, key: string): void {
  conn.prepare(`delete from ${entry.table} where ${keyColumn(entry)} = ?`).run(key);
}

/** Inserts a full row (a re-created seeded row), with its MAC. */
export function insertRow(conn: Database.Database, entry: CoveredEntry, row: Row, mac: string) {
  const columns = Object.keys(row).filter((c) => !entry.derived?.[c]);
  const values: CoveredValue[] = columns.map((c) => row[c] ?? null);
  conn
    .prepare(
      `insert into ${entry.table} (${columns.join(', ')}, ${macColumnOf(entry)}) values (${columns
        .map(() => '?')
        .join(', ')}, ?)`,
    )
    .run(...values, mac);
  writeDerived(conn, entry, String(row[keyColumn(entry)] ?? ''), row);
}

/** Every covered row of a table marked `unsigned` (sealing steps). */
export function markUnsigned(conn: Database.Database, entry: CoveredEntry): void {
  conn
    .prepare(
      `update ${entry.table} set ${macColumnOf(entry)} = 'unsigned'${entry.where ? ` where ${entry.where}` : ''}`,
    )
    .run();
}
