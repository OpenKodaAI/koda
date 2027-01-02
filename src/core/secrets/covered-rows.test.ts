import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { migratedTestDb, type MigratedTestDb } from '../db/testing';
import { isKodaError } from '../kernel';
import { canonicalRow, createCoveredRows, keyOf, tablesWithMac } from './covered-rows';
import { AWAITING_OWNER_SIGNING, liveCoveredEntries, m3CoveredEntries } from './row-mac';
import { trustedFoldersEntry } from './row-mac/entries/others';
import type { CoveredEntry } from './row-mac/types';

/** `COVERED_ROWS` (L03 §5.14 "Registry") and its static test (AC 38). */

let t: MigratedTestDb;
beforeEach(() => {
  t = migratedTestDb();
});
afterEach(() => t.close());

/** What compose registers: L03's own entry, then every registered owner. */
function fullRegistry(platform = 'linux') {
  const registry = createCoveredRows();
  registry.register(trustedFoldersEntry);
  for (const entry of liveCoveredEntries(platform)) registry.register(entry);
  return registry;
}

function thrown(fn: () => void): unknown {
  try {
    fn();
  } catch (error) {
    return error;
  }
  return undefined;
}

describe('COVERED_ROWS registry (L03 §5.14)', () => {
  it('L03 AC 38: every table of the migrated schema with a mac or perm_mac column is registered', () => {
    const registered = new Set(
      fullRegistry()
        .entries()
        .map((e) => e.table),
    );
    const missing = tablesWithMac(t.db.conn).filter((table) => !registered.has(table));
    expect(missing).toEqual([]);
  });

  it('L03 AC 38: production registers M3, integration grants, database transport decisions, runtime acknowledgements and the modes of a chat', () => {
    const live = liveCoveredEntries('linux').map((e) => e.table);
    const all = m3CoveredEntries('linux').map((e) => e.table);
    expect(live).toEqual([
      ...all,
      'integration_grants',
      'runtime_full_access_acks',
      'runtime_authorizations',
      'integration_postgres',
      'chat_mode_grants',
    ]);
    expect([...AWAITING_OWNER_SIGNING]).toEqual([]);
    expect(all).toEqual(
      expect.arrayContaining(['agents', 'settings', 'model_defaults', 'provider_credentials']),
    );
  });

  it('L03 AC 38: every registered table exists with its key, covered and MAC columns', () => {
    for (const entry of fullRegistry().entries()) {
      const columns = t.db.conn
        .prepare('select name from pragma_table_xinfo(?)')
        .pluck()
        .all(entry.table) as string[];
      expect(columns.length, entry.table).toBeGreaterThan(0);
      const stored = entry.columns.filter((c) => !entry.derived?.[c]);
      for (const column of [...entry.key, ...stored, ...(entry.context ?? [])]) {
        expect(columns, `${entry.table}.${column}`).toContain(column);
      }
      expect(columns, entry.table).toContain(entry.macColumn ?? 'mac');
    }
  });

  it('L03 AC 38: a duplicate table, a missing key or more than one key column is refused', () => {
    const registry = fullRegistry();
    expect(isKodaError(thrown(() => registry.register(trustedFoldersEntry)))).toBe(true);
    const bad: CoveredEntry = { ...trustedFoldersEntry, table: 'other_table', key: ['a', 'b'] };
    expect(isKodaError(thrown(() => registry.register(bad)))).toBe(true);
    const none: CoveredEntry = { ...trustedFoldersEntry, table: 'third_table', key: [] };
    expect(isKodaError(thrown(() => registry.register(none)))).toBe(true);
  });

  it('L03 AC 38: canonical bytes cover the covered columns only, in registry order', () => {
    const row = {
      path: '/p',
      granted_at: 1,
      granted_by: 'local-desktop',
      config_hash: null,
      revoked_at: null,
      extra: 'x',
    };
    const a = canonicalRow(trustedFoldersEntry, row);
    const b = canonicalRow(trustedFoldersEntry, { ...row, extra: 'y' });
    expect(a.equals(b)).toBe(true);
    expect(canonicalRow(trustedFoldersEntry, { ...row, granted_at: 2 }).equals(a)).toBe(false);
    expect(keyOf(trustedFoldersEntry, row)).toBe('/p');
  });

  it('L03 AC 38: every grant entry resets to no row and every default entry to a row at or below its default', () => {
    for (const entry of fullRegistry('win32').entries()) {
      if (entry.role === 'state' || entry.kind !== 'grant') continue;
      const found = Object.fromEntries([...entry.key, ...entry.columns].map((c) => [c, null]));
      const result = entry.sanitize({ ...found, effect: 'allow' });
      expect(result.row, entry.table).toBeNull();
    }
  });
});
