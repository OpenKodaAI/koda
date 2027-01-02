import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { migratedTestDb, type MigratedTestDb } from '../../db/testing';
import { canonicalRow, derivedSelect, keyOf, macColumnOf } from '../covered-rows';
import type { Secrets } from '../create-secrets';
import { fakeAnchor } from '../../kernel/testing';
import {
  anchorBridge,
  boot,
  insertAgent,
  insertRule,
  seedBootFacts,
  setUp,
  signedWrite,
  type FakeAnchorLike,
} from './test-harness';
import { readState, stateMacValid } from './state';
import type { Row } from './types';

/**
 * adv-m3 tools #2 (L03 §5.14 "Verification at load", "Freshness"): decisions verify every covered
 * row at each read against what this process verified at load or signed since — MAC **and**
 * `(key, ver)`. A row changed in the database after unlock is not honoured: neither a wider value
 * under the row's current MAC, nor an older signed copy written back (a replay).
 */

let t: MigratedTestDb;
let s: Secrets;

beforeEach(async () => {
  t = migratedTestDb();
  seedBootFacts(t.db);
  s = await boot(t);
  await setUp(s);
});
afterEach(() => {
  s.close();
  t.close();
});

interface Case {
  table: string;
  key: string;
  /** Creates the row (unsigned) when the table has no seeded row for `key`. */
  create?(): void;
  wide: Row;
  narrow: Row;
}

const CASES: Case[] = [
  {
    table: 'runtime_authorizations',
    key: 'flag:codex',
    create() {
      t.db.conn
        .prepare("insert into runtime_authorizations(id,digest) values('flag:codex',?)")
        .run('0'.repeat(64));
    },
    wide: { digest: '1'.repeat(64) },
    narrow: { digest: '2'.repeat(64) },
  },
  {
    table: 'runtime_full_access_acks',
    key: 'fac_1',
    create() {
      t.db.conn
        .exec(`insert into runtime_full_access_acks(id,runtime,target_key,rows_json,ack_version,accepted_at,accepted_by)
       values ('fac_1','codex','local','[]',1,1,'local-desktop')`);
    },
    wide: { revoked_at: null },
    narrow: { revoked_at: 2 },
  },
  {
    table: 'integration_postgres',
    key: 'acc_pg',
    create() {
      t.db.conn
        .exec(`insert into integration_accounts(id,integration_id,external_id,name,handle,auth_method,connected_at)
         values ('acc_pg','postgres','pg','P','P','connection-string',0);
        insert into integration_postgres(account_id,secret_ref,host,port,tls,risk_accepted_at)
         values('acc_pg','secret://sec_test','db.test',5432,'verify-full',null)`);
    },
    wide: { tls: 'disable', risk_accepted_at: 1 },
    narrow: { tls: 'verify-full', risk_accepted_at: null },
  },
  {
    table: 'chat_mode_grants',
    key: 'cnv_1/agt_1',
    create() {
      t.db.conn.exec(`insert into chat_mode_grants(id,conversation_id,agent_id,mode,own_mode,set_at)
         values ('cnv_1/agt_1','cnv_1','agt_1','auto-edit','ask',0)`);
    },
    wide: { mode: 'full-access' },
    narrow: { mode: 'ask' },
  },
  {
    table: 'guardrail_rules',
    key: 'rul_1',
    create: () => insertRule(t.db, 'rul_1', 'ask'),
    wide: { effect: 'allow' },
    narrow: { effect: 'ask' },
  },
  {
    table: 'agents',
    key: 'agt_1',
    create: () => insertAgent(t.db, 'agt_1'),
    wide: { perm_mode: 'full-access', perm_send: 1 },
    narrow: { perm_mode: 'ask', perm_send: 0 },
  },
  {
    table: 'integration_grants',
    key: JSON.stringify(['linear', 'agt_1']),
    create() {
      if (!t.db.conn.prepare("select 1 from agents where id='agt_1'").get())
        insertAgent(t.db, 'agt_1');
      t.db.conn
        .prepare(
          "insert into integration_grants(integration_id,agent_id,updated_at) values ('linear','agt_1',0)",
        )
        .run();
    },
    wide: { access: 'write', ask_first: 0, reply_in_place: 1 },
    narrow: { access: 'off', ask_first: 1, reply_in_place: 0 },
  },
  {
    table: 'unsandboxed_targets',
    key: 'local',
    create: () =>
      t.db.conn
        .prepare(
          "insert into unsandboxed_targets (target_key, allow_unsandboxed) values ('local', 0)",
        )
        .run(),
    wide: { allow_unsandboxed: 1, ack_at: 5, ack_source: 'guardrails' },
    narrow: { allow_unsandboxed: 0, ack_at: null, ack_source: null },
  },
  {
    table: 'budgets',
    key: 'bud_00000000000000000000000001',
    wide: { limit_micro_usd: 900_000_000 },
    narrow: { limit_micro_usd: 1_000_000 },
  },
  {
    table: 'model_defaults',
    key: '1',
    wide: { fallback_allow_crossing: 1 },
    narrow: { fallback_allow_crossing: 0 },
  },
  {
    table: 'provider_credentials',
    key: 'crd_1',
    create() {
      t.db.conn.pragma('foreign_keys = OFF');
      t.db.conn
        .prepare(
          `insert into provider_credentials (id, connection_id, kind, label, created_at, updated_at)
           values ('crd_1', 'con_1', 'api-key', 'k', 0, 0)`,
        )
        .run();
      t.db.conn.pragma('foreign_keys = ON');
    },
    wide: { rotate_on_limit: 1 },
    narrow: { rotate_on_limit: 0 },
  },
  {
    table: 'settings',
    key: 'guardrails.denylistExtra',
    create: () =>
      t.db.conn
        .prepare(
          "insert into settings (key, value, updated_at, updated_by) values ('guardrails.denylistExtra', '[]', 0, 'local-desktop')",
        )
        .run(),
    wide: { value: '[]' },
    narrow: { value: '["~/secret"]' },
  },
  {
    table: 'egress_hosts',
    key: '1000',
    create: () =>
      t.db.conn
        .prepare(
          `insert into egress_hosts (id, host, class, scope, scope_id, source, created_at)
           values (1000, 'example.org', 'fetch-only', 'global', null, 'user', 0)`,
        )
        .run(),
    wide: { class: 'write-capable' },
    narrow: { class: 'fetch-only' },
  },
];

function stored(table: string, key: string): Row {
  const entry = s.coveredRows.get(table);
  if (!entry) throw new Error(table);
  const row = t.db.conn
    .prepare(
      `select t.*${derivedSelect(entry)} from ${table} t where t.${entry.key[0] ?? 'id'} = ?`,
    )
    .get(key) as Row | undefined;
  if (!row) throw new Error(`${table} ${key} missing`);
  return row;
}

/** A write by the row's owner through the protocol (signed at the next epoch). */
async function ownerWrite(table: string, key: string, values: Row): Promise<string> {
  const entry = s.coveredRows.get(table);
  if (!entry) throw new Error(table);
  const row = { ...stored(table, key), ...values };
  let mac = '';
  await signedWrite(s, t.db, table, row, (conn, signed) => {
    mac = signed;
    foreign(conn, table, key, values, signed);
  });
  expect(keyOf(entry, row)).toBe(key);
  return mac;
}

/** A write as any process that can open `koda.db` would make it. */
function foreign(
  conn: MigratedTestDb['db']['conn'],
  table: string,
  key: string,
  values: Row,
  mac: string,
) {
  const entry = s.coveredRows.get(table);
  if (!entry) throw new Error(table);
  const sets = Object.keys(values).map((c) => `${c} = ?`);
  conn
    .prepare(
      `update ${table} set ${[...sets, `${macColumnOf(entry)} = ?`].join(', ')} where ${
        entry.key[0] ?? 'id'
      } = ?`,
    )
    .run(...Object.values(values), mac, key);
}

function decided(table: string, key: string): Row | null {
  return s.rowMac.reader.effective(table, stored(table, key));
}

function verified(table: string, key: string): boolean {
  const entry = s.coveredRows.get(table);
  if (!entry) throw new Error(table);
  const row = stored(table, key);
  return s.vault.verifyRowMac(
    table,
    key,
    canonicalRow(entry, row),
    String(row[macColumnOf(entry)]),
  );
}

const pick = (row: Row | null, columns: readonly string[]) =>
  row === null ? null : Object.fromEntries(columns.map((c) => [c, row[c] ?? null]));

/** A grant is absent; a `default` row reads narrowed (an absent-is-default row may read absent). */
function expectNarrow(c: Case, seen: Row | null) {
  const entry = s.coveredRows.get(c.table);
  if (entry?.kind === 'grant' || (entry?.absentIsDefault && seen === null)) {
    expect(seen).toBeNull();
    return;
  }
  expect(seen).toEqual(pick(c.narrow, Object.keys(c.wide)));
}

describe('L03 AC 5: rekey with verified permissions', () => {
  it('keeps every registered row at its signed version under the new key', async () => {
    const passphrase = t.ids.next('vk');
    await s.vault.setup({ method: 'passphrase', passphrase }, 'local-desktop');
    t.db.conn
      .prepare(
        "insert into trusted_folders (path, granted_at, granted_by) values ('/test', 0, 'local-desktop')",
      )
      .run();
    t.db.conn
      .prepare(
        `
      insert into tool_definitions (name, origin, group_key, description, input_schema, classes,
        timeout_ms, timeout_max_ms, enabled, definition_hash, token_estimate, updated_at)
      values ('read_file', 'native', 'files', 'd', '{}', '["read"]', 1000, 1000, 0, ?, 1, 0)
    `,
      )
      .run('a'.repeat(64));
    const cases = [
      ...CASES,
      { table: 'trusted_folders', key: '/test', wide: { granted_at: 1 } },
      { table: 'tool_definitions', key: 'read_file', wide: { enabled: 0 } },
    ];
    expect(cases.map((c) => c.table).sort()).toEqual(
      s.coveredRows
        .rowEntries()
        .map((e) => e.table)
        .sort(),
    );
    for (const c of cases) {
      if ('create' in c) c.create?.();
      await ownerWrite(c.table, c.key, c.wide);
      expect(verified(c.table, c.key)).toBe(true);
    }
    const before = readState(t.db.conn);
    const old = s.vault.activeKey().id;
    expect(await s.vault.rekey({ passphrase }, 'local-desktop')).toBe(0);
    expect(s.vault.keyFor(old) === undefined).toBe(true);
    const current = readState(t.db.conn);
    expect(current.epoch).toBe(before.epoch);
    expect(current.row_versions).toEqual(before.row_versions);
    expect(stateMacValid(current, s.vault.keyFor)).toBe(true);
    s.close();
    s = await boot(t);
    await s.vault.unlock({ passphrase }, 'local-desktop');
    expect(await s.rowMac.load()).toBe('verified');
    for (const c of cases) {
      expect(verified(c.table, c.key), c.table).toBe(true);
      expect(decided(c.table, c.key)).toMatchObject(c.wide);
    }
    expect(s.rowMac.integrity.view().resets).toEqual([]);
  });

  it('rejects replay even when the old key could sign the value again', async () => {
    const passphrase = t.ids.next('vk');
    await s.vault.setup({ method: 'passphrase', passphrase }, 'local-desktop');
    const c = CASES.find((row) => row.table === 'budgets');
    if (!c) throw new Error('budgets');
    const old = await ownerWrite(c.table, c.key, c.wide);
    await ownerWrite(c.table, c.key, c.narrow);
    foreign(t.db.conn, c.table, c.key, c.wide, old);
    await s.vault.rekey({ passphrase }, 'local-desktop');
    expect(s.rowMac.integrity.view().resets).toContainEqual({
      table: c.table,
      id: c.key,
      cause: 'replayed',
    });
    expect(verified(c.table, c.key)).toBe(true);
    expect(decided(c.table, c.key)).toMatchObject(c.narrow);
  });
});

describe('covered rows are verified at each read (adv-m3 tools #2)', () => {
  it.each(CASES)('$table: an older signed copy written back is not honoured', async (c) => {
    c.create?.();
    const wideMac = await ownerWrite(c.table, c.key, c.wide);
    expect(verified(c.table, c.key)).toBe(true);
    await ownerWrite(c.table, c.key, c.narrow);
    // Replay: the wider values with the MAC they were signed with, after the narrowing.
    foreign(t.db.conn, c.table, c.key, c.wide, wideMac);
    expect(verified(c.table, c.key)).toBe(false);
    const columns = Object.keys(c.wide);
    const seen = pick(decided(c.table, c.key), columns);
    expectNarrow(c, seen);
    // Until the load has reset and reported it, every mode is capped at `ask`.
    expect(s.rowMac.reader.capAtAsk()).toBe(true);
  });

  it.each(CASES)('$table: a wider value under the current MAC is not honoured', async (c) => {
    c.create?.();
    const mac = await ownerWrite(c.table, c.key, c.narrow);
    foreign(t.db.conn, c.table, c.key, c.wide, mac);
    expect(verified(c.table, c.key)).toBe(false);
    const columns = Object.keys(c.wide);
    const seen = pick(decided(c.table, c.key), columns);
    expectNarrow(c, seen);
  });

  it('guardrail_state: clearing review_pending on disk lifts no cap', async () => {
    insertRule(t.db, 'rul_x', 'allow', 'vk_bogus:1:AAAA');
    await s.rowMac.load(); // inserted with a bad MAC: reset, capped
    expect(s.rowMac.reader.capAtAsk()).toBe(true);
    t.db.conn.prepare('update guardrail_state set review_pending = 0').run();
    expect(s.rowMac.reader.capAtAsk()).toBe(true);
  });

  it('after the load the row is reset, reported and signed again', async () => {
    const c = CASES.find((x) => x.table === 'budgets');
    if (!c) throw new Error('budgets');
    const wideMac = await ownerWrite(c.table, c.key, c.wide);
    await ownerWrite(c.table, c.key, c.narrow);
    foreign(t.db.conn, c.table, c.key, c.wide, wideMac);
    expect(decided(c.table, c.key)?.limit_micro_usd).toBe(1_000_000);
    await s.rowMac.load();
    expect(s.rowMac.integrity.view().resets).toEqual([
      { table: 'budgets', id: c.key, cause: 'replayed' },
    ]);
    expect(verified(c.table, c.key)).toBe(true);
    expect(decided(c.table, c.key)?.limit_micro_usd).toBe(1_000_000);
  });

  it('a changed matcher cannot replace an active ask before or after repair', async () => {
    insertRule(t.db, 'rul_ask', 'ask');
    const mac = await ownerWrite('guardrail_rules', 'rul_ask', { enabled: 1 });
    foreign(t.db.conn, 'guardrail_rules', 'rul_ask', { enabled: 0, tool_name: 'shell' }, mac);
    expect(s.rowMac.reader.missing('guardrail_rules')).toEqual([
      expect.objectContaining({ id: 'rul_ask', enabled: 1, tool_name: 'read_file' }),
    ]);
    await s.rowMac.load();
    expect(stored('guardrail_rules', 'rul_ask')).toMatchObject({
      enabled: 1,
      tool_name: 'read_file',
    });
    expect(verified('guardrail_rules', 'rul_ask')).toBe(true);
  });

  it('a previously signed plan restriction survives an in-place change and repair', async () => {
    insertAgent(t.db, 'agt_plan');
    const mac = await ownerWrite('agents', 'agt_plan', { perm_mode: 'plan' });
    foreign(t.db.conn, 'agents', 'agt_plan', { perm_mode: 'full-access', perm_send: 1 }, mac);
    expect(decided('agents', 'agt_plan')).toMatchObject({ perm_mode: 'plan', perm_send: 0 });
    await s.rowMac.load();
    expect(stored('agents', 'agt_plan')).toMatchObject({ perm_mode: 'plan', perm_send: 0 });
    expect(verified('agents', 'agt_plan')).toBe(true);
  });

  it('adv-m3 tools #13: an extra folder inserted, or the output-folder restriction lifted, after signing grants nothing', async () => {
    insertAgent(t.db, 'agt_2');
    await ownerWrite('agents', 'agt_2', { perm_mode: 'ask' });
    expect(decided('agents', 'agt_2')).toMatchObject({
      extra_dirs: '[]',
      restrict_to_output_dir: 1,
    });
    t.db.conn
      .prepare(
        "insert into agent_extra_dirs (agent_id, path, access, added_at) values ('agt_2', '/', 'write', 0)",
      )
      .run();
    t.db.conn.prepare("update agents set restrict_to_output_dir = 0 where id = 'agt_2'").run();
    expect(verified('agents', 'agt_2')).toBe(false);
    expect(decided('agents', 'agt_2')).toMatchObject({
      extra_dirs: '[]',
      restrict_to_output_dir: 1,
    });
    // The load resets it: the inserted folder row is removed, the restriction restored.
    await s.rowMac.load();
    expect(
      t.db.conn
        .prepare("select count(*) from agent_extra_dirs where agent_id = 'agt_2'")
        .pluck()
        .get(),
    ).toBe(0);
    expect(
      t.db.conn
        .prepare("select restrict_to_output_dir from agents where id = 'agt_2'")
        .pluck()
        .get(),
    ).toBe(1);
  });

  it('a load running while an owner signs never regresses the verified record', async () => {
    const c = CASES.find((x) => x.table === 'model_defaults');
    if (!c) throw new Error('model_defaults');
    // macOS-style anchor whose reads take a while, so the load awaits across the owner's write.
    s.close();
    const inner = fakeAnchor();
    const slow: FakeAnchorLike = {
      read: async () => {
        for (let i = 0; i < 50; i += 1) await new Promise((r) => setImmediate(r));
        return inner.read();
      },
      write: (v) => inner.write(v),
      delete: () => inner.delete(),
    };
    t.close();
    t = migratedTestDb();
    seedBootFacts(t.db);
    s = await boot(t, { platform: 'darwin', bridge: anchorBridge(slow) });
    await setUp(s);
    for (let i = 0; i < 5; i += 1) {
      const loading = s.rowMac.load();
      await ownerWrite(c.table, c.key, i % 2 === 0 ? c.wide : c.narrow);
      await loading;
      expect(verified(c.table, c.key)).toBe(true);
      await ownerWrite(c.table, c.key, c.narrow);
      expect(verified(c.table, c.key)).toBe(true);
    }
  });
});
