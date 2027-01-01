import Database from 'better-sqlite3';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { migratedTestDb, type MigratedTestDb } from '../../db/testing';
import type { Secrets } from '../create-secrets';
import { P, boot, insertAgent, seedBootFacts, setUp, signedWrite, unlock } from './test-harness';

let t: MigratedTestDb;
let s: Secrets;
const table = 'tool_definitions';
const row = { name: 'read_file', classes: '["read"]', classes_override: null, enabled: 1 };

beforeEach(async () => {
  t = migratedTestDb();
  seedBootFacts(t.db);
  s = await boot(t);
  await setUp(s);
  await insertTool(row);
});

async function insertTool(definition: typeof row) {
  await signedWrite(s, t.db, table, definition, (conn, mac) => {
    conn
      .prepare(
        `insert into tool_definitions (name, origin, group_key, description, input_schema,
      classes, timeout_ms, timeout_max_ms, enabled, definition_hash, token_estimate, updated_at, mac)
      values (?, 'native', 'files', 'd', '{}', ?, 1000, 1000, 1, ?, 1, 0, ?)`,
      )
      .run(definition.name, definition.classes, 'a'.repeat(64), mac);
  });
}

afterEach(() => {
  s.close();
  t.close();
});

const read = () => s.rowMac.reader.effective(table, row);

function disableFromPeer() {
  const peer = new Database(t.file);
  try {
    peer.exec('create index test_overlay_col on guardrail_narrowings(col)');
    peer
      .prepare(
        `insert into guardrail_narrowings (tbl,row_key,col,value,at,by)
      values (?,?,'enabled','0',0,?)`,
      )
      .run(table, row.name, P);
  } finally {
    peer.close();
  }
}

it('L15 §8 bounds statement preparation for 500 signed permission reads', () => {
  const prepare = vi.spyOn(t.db.conn, 'prepare');
  try {
    for (let i = 0; i < 500; i++) expect(read()).toEqual(row);
    expect(prepare.mock.calls.length).toBeLessThanOrEqual(2);
  } finally {
    prepare.mockRestore();
  }
});

it('L03 §5.14 sees pending restrictions, rollback and a second writer on a warm reader', async () => {
  expect(read()).toEqual(row);
  expect(() =>
    t.db.write((tx) => {
      s.rowMac.narrow(tx, table, row.name, 'enabled', 0, P);
      expect(read()?.enabled).toBe(0);
      throw new Error('rollback');
    }),
  ).toThrow('rollback');
  expect(read()).toEqual(row);
  disableFromPeer();
  expect(read()?.enabled).toBe(0);
  s.close();
  s = await boot(t);
  expect(read()?.enabled).toBe(0);
  await unlock(s);
  expect(read()?.enabled).toBe(0);
  t.db.write((tx) => s.rowMac.revoke(tx, table, row.name, P));
  expect(read()).toBeNull();
});

it('L03 §5.14 detects a changed signature even when the covered values are identical', async () => {
  expect(read()).toEqual(row);
  expect(s.rowMac.reader.capAtAsk()).toBe(false);
  t.db.conn.prepare("update tool_definitions set mac='unsigned' where name=?").run(row.name);
  read();
  expect(s.rowMac.reader.capAtAsk()).toBe(true);
  await s.rowMac.load();
  expect(s.rowMac.integrity.view().resets).toContainEqual(
    expect.objectContaining({ table, id: row.name }),
  );
});

it('L03 AC 42 keeps a locked agent at ask despite a wider overlay on a warm lookup', async () => {
  insertAgent(t.db, 'agt_live');
  await s.rowMac.load();
  s.close();
  s = await boot(t);
  const agent = { id: 'agt_live', perm_mode: 'ask' };
  const mode = () => s.rowMac.reader.effective('agents', agent)?.perm_mode;
  expect(mode()).toBe('ask');
  t.db.write((tx) => {
    s.rowMac.narrow(tx, 'agents', agent.id, 'perm_mode', 'full-access', P);
    s.rowMac.narrow(tx, 'agents', 'agt_other', 'perm_mode', 'plan', P);
  });
  expect(mode()).toBe('ask');
  await unlock(s);
  expect(t.db.conn.prepare('select perm_mode from agents where id=?').pluck().get(agent.id)).toBe(
    'ask',
  );
});

it('L15 §8 applies ordered narrowings and revocations in each signed listing', async () => {
  const batch = () => s.rowMac.reader.effectiveMany?.(table, [row, row]);
  expect(batch()).toEqual([row, row]);
  expect(() =>
    t.db.write((tx) => {
      s.rowMac.narrow(tx, table, row.name, 'enabled', 0, P);
      expect(batch()).toEqual([
        { ...row, enabled: 0 },
        { ...row, enabled: 0 },
      ]);
      s.rowMac.revoke(tx, table, row.name, P);
      expect(batch()).toEqual([null, null]);
      throw new Error('rollback');
    }),
  ).toThrow('rollback');
  expect(batch()).toEqual([row, row]);
  disableFromPeer();
  expect(batch()?.[0]?.enabled).toBe(0);
  s.close();
  s = await boot(t);
  expect(batch()?.[0]?.enabled).toBe(0);
  await unlock(s);
  expect(batch()?.[0]?.enabled).toBe(0);
});

it('L03 §5.14 checks every input and refuses an older signed generation on a new listing', async () => {
  const reader = s.rowMac.reader;
  const old = t.db.conn
    .prepare('select mac from tool_definitions where name=?')
    .pluck()
    .get(row.name);
  expect(reader.effectiveMany?.(table, [row])).toEqual([row]);
  const disabled = { ...row, enabled: 0 };
  await signedWrite(s, t.db, table, disabled, (conn, mac) => {
    conn.prepare('update tool_definitions set enabled=0, mac=? where name=?').run(mac, row.name);
  });
  expect(reader.effectiveMany?.(table, [disabled])).toEqual([disabled]);
  t.db.conn.prepare('update tool_definitions set enabled=1, mac=? where name=?').run(old, row.name);
  expect(reader.effectiveMany?.(table, [row])).toEqual([disabled]);
  expect(reader.capAtAsk()).toBe(true);
  await s.rowMac.load();
  expect(s.rowMac.integrity.view().resets).toContainEqual({
    table,
    id: row.name,
    cause: 'replayed',
  });
});

it('L03 §5.14 signals a bad middle input even if both neighbours verify', async () => {
  const reader = s.rowMac.reader;
  const altered = { ...row, enabled: 0 };
  expect(reader.capAtAsk()).toBe(false);
  expect(reader.effectiveMany?.(table, [row, altered, row])).toEqual([row, altered, row]);
  expect(reader.capAtAsk()).toBe(true);
  await s.rowMac.load();
});

it('L03 §5.14 closes the read transaction after a failed lookup', () => {
  const reader = s.rowMac.reader;
  expect(reader.effectiveMany?.(table, [])).toEqual([]);
  t.db.conn.exec('alter table guardrail_narrowings rename to hidden_overlay');
  expect(() => reader.effectiveMany?.(table, [row])).toThrow();
  expect(t.db.conn.inTransaction).toBe(false);
  t.db.conn.exec('alter table hidden_overlay rename to guardrail_narrowings');
  expect(reader.effectiveMany?.(table, [row])).toEqual([row]);
});

it('L03 §5.14 binds each restriction to its own key and keeps both extra classes', async () => {
  const other = { ...row, name: 'read_sibling' };
  await insertTool(other);
  t.db.write((tx) => {
    s.rowMac.narrow(tx, table, row.name, 'classes_override', '["write"]', P);
    s.rowMac.revoke(tx, table, other.name, P);
    s.rowMac.narrow(tx, table, row.name, 'classes_override', '["execute"]', P);
  });
  const expected = read();
  expect(JSON.parse(String(expected?.classes_override))).toEqual(
    expect.arrayContaining(['write', 'execute']),
  );
  expect(s.rowMac.reader.effectiveMany?.(table, [other, row])).toEqual([null, expected]);
});

it('L03 §5.14 reads a single snapshot and observes a competing commit at the next point read', () => {
  const registry = s.coveredRows;
  const get = registry.get;
  const spy = vi.spyOn(registry, 'get').mockImplementationOnce((name) => {
    expect(t.db.conn.inTransaction).toBe(true);
    disableFromPeer();
    return get(name);
  });
  try {
    expect(s.rowMac.reader.effectiveMany?.(table, [row, row])).toEqual([row, row]);
    expect(spy).toHaveBeenCalled();
  } finally {
    spy.mockRestore();
  }
  expect(read()?.enabled).toBe(0);
  expect(s.rowMac.reader.effectiveMany?.(table, [row])?.[0]?.enabled).toBe(0);
});

it('L03 §5.14 resolves input getters before opening the inventory snapshot', () => {
  const last = {
    ...row,
    get enabled() {
      expect(t.db.conn.inTransaction).toBe(false);
      t.db.write((tx) => s.rowMac.revoke(tx, table, row.name, P));
      return 1;
    },
  };
  expect(s.rowMac.reader.effectiveMany?.(table, [row, last])).toEqual([null, null]);
});

it('L08 AC 18 checks missing tool keys without projecting signatures before verification', async () => {
  const reader = s.rowMac.reader;
  await insertTool({ ...row, name: 'read_other' });
  let projections = 0;
  t.db.conn.function('observe_projection', () => {
    projections++;
    return 'unsigned';
  });
  t.db.conn.exec(`create temp view tool_definitions as
    select name, classes_override, enabled, classes, origin, observe_projection() as mac
    from main.tool_definitions`);
  const prepare = vi.spyOn(t.db.conn, 'prepare');
  try {
    expect(reader.missing(table)).toEqual([]);
    expect(prepare.mock.calls.length).toBeLessThanOrEqual(2);
    expect(reader.capAtAsk()).toBe(false);
    expect(projections).toBe(0);
    reader.effectiveMany?.(table, [row]);
    expect(projections).toBe(1);
    expect(reader.capAtAsk()).toBe(true);
  } finally {
    prepare.mockRestore();
    t.db.conn.exec('drop view temp.tool_definitions');
  }
  await s.rowMac.load();
});

it('L03 §5.14 distinguishes an expected revocation from an unreported deleted tool', async () => {
  const reader = s.rowMac.reader;
  t.db.conn.prepare('delete from tool_definitions where name = ?').run(row.name);
  expect(() =>
    t.db.write((tx) => {
      s.rowMac.revoke(tx, table, row.name, P);
      expect(reader.missing(table)).toEqual([]);
      expect(reader.capAtAsk()).toBe(false);
      throw new Error('rollback');
    }),
  ).toThrow('rollback');
  expect(reader.missing(table)).toEqual([]);
  expect(reader.capAtAsk()).toBe(true);
  await s.rowMac.load();
});

it('L15 §8 reads the signatures for a large batch in one query without losing duplicate or missing keys', async () => {
  const sibling = { ...row, name: 'read_sibling' };
  await insertTool(sibling);
  const rows = Array.from({ length: 500 }, (_, i) => (i % 3 ? row : sibling));
  const reader = s.rowMac.reader;
  const prepare = vi.spyOn(t.db.conn, 'prepare');
  try {
    expect(reader.effectiveMany?.(table, rows)).toEqual(rows);
    const vectors = prepare.mock.calls.filter(
      ([sql]) => /json_each/i.test(sql) && sql.includes(table),
    );
    expect(vectors).toHaveLength(1);
    expect(reader.capAtAsk()).toBe(false);
  } finally {
    prepare.mockRestore();
  }
  expect(() =>
    t.db.write((tx) => {
      s.rowMac.narrow(tx, table, row.name, 'enabled', 0, P);
      s.rowMac.revoke(tx, table, sibling.name, P);
      expect(reader.effectiveMany?.(table, rows)).toEqual(
        rows.map((r) => (r === row ? { ...row, enabled: 0 } : null)),
      );
      throw new Error('rollback');
    }),
  ).toThrow('rollback');
  expect(reader.effectiveMany?.(table, rows)).toEqual(rows);
  rows[200] = { ...row, name: 'read_missing', enabled: 0 };
  const changed = reader.effectiveMany?.(table, rows);
  expect(changed?.[200]?.enabled).toBe(0);
  expect(changed?.[201]).toEqual(sibling);
  expect(reader.capAtAsk()).toBe(true);
  await s.rowMac.load();
});

it('L03 §5.14 keeps the registered filter when verifying a batch', async () => {
  const reader = s.rowMac.reader;
  const rows = Array.from({ length: 100 }, () => row);
  const get = s.coveredRows.get;
  const entry = get(table)!;
  const filtered = { ...entry, where: "name <> 'read_file'" };
  const spy = vi
    .spyOn(s.coveredRows, 'get')
    .mockImplementation((key) => (key === table ? filtered : get(key)));
  try {
    expect(reader.capAtAsk()).toBe(false);
    reader.effectiveMany?.(table, rows);
    expect(reader.capAtAsk()).toBe(true);
  } finally {
    spy.mockRestore();
  }
  await s.rowMac.load();
});

it('L03 §5.14 rejects failed or ambiguous batch lookups and closes the snapshot', () => {
  const reader = s.rowMac.reader;
  const rows = Array.from({ length: 100 }, () => row);
  t.db.conn.function('missing_signature', () => {
    throw new Error('synthetic failure');
  });
  t.db.conn.exec(
    'CREATE TEMP VIEW tool_definitions AS SELECT name, missing_signature() AS mac FROM main.tool_definitions',
  );
  try {
    expect(() => reader.effectiveMany?.(table, rows)).toThrow('synthetic failure');
    expect(t.db.conn.inTransaction).toBe(false);
  } finally {
    t.db.conn.exec('DROP VIEW temp.tool_definitions');
  }
  t.db.conn.exec(`CREATE TEMP VIEW tool_definitions AS SELECT name,mac FROM main.tool_definitions
      UNION ALL SELECT name,mac FROM main.tool_definitions`);
  try {
    expect(() => reader.effectiveMany?.(table, rows)).toThrow(
      expect.objectContaining({ code: 'core.internal' }),
    );
    expect(t.db.conn.inTransaction).toBe(false);
  } finally {
    t.db.conn.exec('DROP VIEW temp.tool_definitions');
  }
  expect(reader.effectiveMany?.(table, rows)).toEqual(rows);
});

it('L03 §5.14 rechecks the signed bytes at every position of a repeated key', async () => {
  const reader = s.rowMac.reader;
  const rows = Array.from({ length: 100 }, () => row);
  expect(reader.effectiveMany?.(table, rows)).toEqual(rows);
  expect(reader.capAtAsk()).toBe(false);
  rows[30] = { ...row, enabled: 0 };
  expect(reader.effectiveMany?.(table, rows)).toEqual(rows);
  expect(reader.capAtAsk()).toBe(true);
  await s.rowMac.load();
});

it('L03 §5.14 keeps point semantics for unusual keys and skips signatures when locked', async () => {
  const unusual = { ...row, name: 'read_file\0suffix' };
  await insertTool(unusual);
  const rows = Array.from({ length: 100 }, () => row);
  rows[10] = unusual;
  const prepare = vi.spyOn(t.db.conn, 'prepare');
  try {
    expect(s.rowMac.reader.effectiveMany?.(table, rows)).toEqual(rows);
    expect(
      prepare.mock.calls.some(([sql]) => /from tool_definitions where name = \?/iu.test(sql)),
    ).toBe(true);
    expect(s.rowMac.reader.capAtAsk()).toBe(false);
  } finally {
    prepare.mockRestore();
  }
  s.close();
  s = await boot(t);
  rows[10] = row;
  const locked = vi.spyOn(t.db.conn, 'prepare');
  try {
    expect(s.rowMac.reader.effectiveMany?.(table, rows)).toEqual(rows);
    expect(locked.mock.calls.every(([sql]) => !sql.includes(table))).toBe(true);
  } finally {
    locked.mockRestore();
  }
});
