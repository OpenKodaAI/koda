import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { SETTINGS_REGISTRY } from '@koda/contracts/settings';
import { MIGRATIONS, migratedTestDb, type MigratedTestDb } from '../../db/testing';
import { testKeyWrapper } from '../../api/testing';
import { fakeAnchor, settleOnClock } from '../../kernel/testing';
import { KodaError } from '../../kernel';
import { recordingFaults, type FaultPoints } from '../../kernel/faults';
import type { Secrets } from '../create-secrets';
import { COVERED_RESET_LABEL } from './sanitizer';
import { SEAL_MARKER_KEY } from './seal';
import {
  P,
  anchorBridge,
  boot,
  eventsNamed,
  insertAgent,
  insertRule,
  ruleRow,
  seedBootFacts,
  setUp,
  signedWrite,
  unlock,
  type BootOptions,
  type FakeAnchorLike,
} from './test-harness';

/** The sealing step (L03 §5.14 lifecycle): import, foreign restore, vault reset and R104. */

let t: MigratedTestDb;
let s: Secrets | undefined;

beforeEach(() => {
  t = migratedTestDb();
  seedBootFacts(t.db);
});
afterEach(() => {
  s?.close();
  s = undefined;
  t.close();
});

async function restart(options: BootOptions = {}): Promise<Secrets> {
  s?.close();
  s = await boot(t, options);
  return s;
}

/** Advances the fake clock while `promise` waits on it (see `settleOnClock`). */
const settle = <T>(promise: Promise<T>): Promise<T> => settleOnClock(t.clock, promise);

const count = (sql: string) => t.db.conn.prepare(sql).pluck().get();

/** What storage's sanitizing transaction does to `koda.db.next` (L02 §5.8 step 8, then sanitizers). */
function importInto(secrets: Secrets) {
  return t.db.write((tx) => {
    tx.conn
      .prepare("update kernel_meta set value = ? where key = 'data.epoch'")
      .run(JSON.stringify('01J00000000000000000000EP2'));
    tx.conn
      .prepare(
        "delete from kernel_meta where key in ('guardrail.legacySealDone', 'guardrail.anchor')",
      )
      .run();
    return secrets.rowMac.sanitizer.sanitize(tx.conn);
  });
}

function insertArchiveRows() {
  insertAgent(t.db, 'agt_1');
  t.db.conn
    .prepare(
      `insert into budgets (id, scope, agent_id, limit_micro_usd, basis, created_at, updated_at)
       values ('bud_agent1', 'agent-day', 'agt_1', 1000000, 'billable', 0, 0)`,
    )
    .run();
  insertRule(t.db, 'rul_ask', 'ask', 'vk_01J0000000000000000000OTHER:3:AAAA');
  insertRule(t.db, 'rul_allow', 'allow', 'vk_01J0000000000000000000OTHER:4:AAAA');
  t.db.conn
    .prepare("insert into unsandboxed_targets (target_key, allow_unsandboxed) values ('local', 0)")
    .run();
  t.db.conn
    .prepare(
      `insert into tool_definitions (name, origin, group_key, description, input_schema, classes,
         timeout_ms, timeout_max_ms, enabled, definition_hash, token_estimate, updated_at)
       values ('read_file', 'native', 'files', 'd', '{}', '["read"]', 1000, 1000, 0, ?, 1, 0)`,
    )
    .run('a'.repeat(64));
}

describe('sealing step (L03 §5.14)', () => {
  it('resets runtime disclosures and deletes execution grants on replacement', async () => {
    s = await boot(t);
    await setUp(s);
    t.db.conn.exec(`
      insert into runtime_disclosures values ('codex',1,0);
      insert into runtime_authorizations(id,digest) values ('flag:codex',printf('%064x',1));
      insert into runtime_full_access_acks(id,runtime,target_key,rows_json,ack_version,accepted_at,accepted_by)
        values ('fac_a','codex','local','[]',1,0,'local-desktop');
      insert into integration_accounts(id,integration_id,external_id,name,handle,auth_method,connected_at)
        values ('acc_pg','postgres','pg','P','P','connection-string',0);
      insert into integration_postgres(account_id,secret_ref,host,port,tls,risk_accepted_at)
        values ('acc_pg','secret://sec_test','db.test',5432,'require',1);
    `);
    const rows = importInto(s);
    expect(rows.map(({ kind }) => kind)).toEqual(
      expect.arrayContaining([
        'runtime_full_access_acks',
        'runtime_authorizations',
        'integration_postgres',
      ]),
    );
    for (const table of [
      'runtime_disclosures',
      'runtime_full_access_acks',
      'runtime_authorizations',
      'integration_postgres',
    ])
      expect(count('select count(*) from ' + table)).toBe(0);
  });
  it('seals M5 grants before upgrade even when the live registry also covers M6', async () => {
    s = await boot(t);
    await setUp(s);
    const older = migratedTestDb({ migrations: MIGRATIONS.filter((m) => m.id < '20261224') });
    try {
      seedBootFacts(older.db);
      insertRule(older.db, 'rul_legacy', 'allow');
      const items = older.db.write(({ conn }) => s?.rowMac.sanitizer.sanitize(conn));
      expect(items).toContainEqual({
        kind: 'guardrail_rules',
        id: 'rul_legacy',
        labelKey: COVERED_RESET_LABEL,
      });
      expect(
        older.db.conn.prepare("select id from guardrail_rules where id='rul_legacy'").get(),
      ).toBeUndefined();
    } finally {
      older.close();
    }
  });
  it('L03 AC 44 / L03 AC 43: import.sanitize keeps the $1 budget, the ask rule, the target at 0 and the disabled tool, deletes the allow rule, and caps nothing after unlock', async () => {
    s = await boot(t, { platform: 'win32' });
    await setUp(s);
    insertArchiveRows();
    const items = importInto(s);
    expect(items).toEqual(
      expect.arrayContaining([
        { kind: 'guardrail_rules', id: 'rul_allow', labelKey: COVERED_RESET_LABEL },
      ]),
    );
    await restart({ platform: 'win32' });
    await unlock(s);
    expect(count("select limit_micro_usd from budgets where id = 'bud_agent1'")).toBe(1_000_000);
    expect(t.db.conn.prepare('select id, mac from guardrail_rules').all()).toEqual([
      { id: 'rul_ask', mac: expect.stringMatching(/^vk_/) as unknown },
    ]);
    expect(
      t.db.conn.prepare('select allow_unsandboxed, ack_at from unsandboxed_targets').get(),
    ).toEqual({
      allow_unsandboxed: 0,
      ack_at: null,
    });
    expect(count("select enabled from tool_definitions where name = 'read_file'")).toBe(0);
    expect(eventsNamed(t.db, 'row_mac.invalid')).toEqual([]);
    expect(eventsNamed(t.db, 'guardrails.integrity_failed')).toEqual([]);
    expect(s.rowMac.reader.capAtAsk()).toBe(false);
    expect(s.rowMac.integrity.view().reviewPending).toBe(false);
  });

  it('L03 AC 38: import.sanitize leaves no disclosure, no widened target, the default denylistExtra, and no integrity cap after unlock', async () => {
    s = await boot(t);
    await setUp(s);
    await signedWrite(
      s,
      t.db,
      'settings',
      { key: 'guardrails.denylistExtra', value: '["~/secret"]' },
      (conn, mac) => {
        conn
          .prepare(
            "insert into settings (key, value, updated_at, updated_by, mac) values (?, ?, 0, 'local-desktop', ?)",
          )
          .run('guardrails.denylistExtra', '["~/secret"]', mac);
      },
    );
    t.db.conn
      .prepare("update settings set value = '[]' where key = 'guardrails.denylistExtra'")
      .run();
    t.db.conn
      .prepare(
        "insert into unsandboxed_targets (target_key, allow_unsandboxed, ack_at, ack_source) values ('local', 1, 5, 'guardrails')",
      )
      .run();
    importInto(s);
    expect(count('select count(*) from unsandboxed_targets')).toBe(0);
    expect(count("select value from settings where key = 'guardrails.denylistExtra'")).toBe('[]');
    await restart();
    await unlock(s);
    expect(eventsNamed(t.db, 'guardrails.integrity_failed')).toEqual([]);
    // Nothing to accept: the review lists no found value to re-sign.
    expect(s.rowMac.integrity.view()).toEqual({
      reviewPending: false,
      resets: [],
      anchorUnconfirmed: null,
    });
  });

  it('L26 AC 24: import keeps the narrower value for every guardrails registry key', async () => {
    s = await boot(t);
    await setUp(s);
    const cases = [
      ['guardrails.limits.unattendedWallMinutes', 120, 30],
      ['guardrails.limits.identicalCalls', 9, 3],
      ['guardrails.limits.repeatedCallResults', 1, 1],
      ['guardrails.limits.consecutiveFailures', 20, 10],
      ['guardrails.approvalExpiry.attendedMinutes', 600, 600],
      ['guardrails.approvalExpiry.unattendedMinutes', 90, 30],
      ['guardrails.approvalExpiry.remoteCallMinutes', 20, 10],
      ['guardrails.denylistExtra', ['~/private'], ['~/private']],
      ['guardrails.sandboxReadExtra', ['/fixture'], []],
      ['guardrails.tasks.maxChainDepth', 1, 1],
      ['guardrails.tasks.maxSystemStartsPerRootRun', 15, 5],
      ['guardrails.auditRetentionDays', 10, 90],
    ] as const;
    const keys = Object.keys(SETTINGS_REGISTRY).filter((key) => key.startsWith('guardrails.'));
    expect(cases.map(([key]) => key).sort()).toEqual(keys.sort());
    const insert = t.db.conn.prepare(
      "insert into settings (key, value, updated_at, updated_by) values (?, ?, 0, 'local-desktop')",
    );
    for (const [key, value] of cases) {
      expect(SETTINGS_REGISTRY[key].schema.safeParse(value).success, key).toBe(true);
      insert.run(key, JSON.stringify(value));
    }
    importInto(s);
    const read = t.db.conn.prepare('select value from settings where key=?').pluck();
    for (const [key, , expected] of cases)
      expect(read.get(key), key).toBe(JSON.stringify(expected));
  });

  it('L09 AC 71 / L03 AC 44: a fresh win32 database has no unsandboxed_targets row, defaults local to allowed, and its first unlock reports nothing', async () => {
    s = await boot(t, { platform: 'win32' });
    await setUp(s);
    expect(count('select count(*) from unsandboxed_targets')).toBe(0);
    const entry = s.coveredRows.get('unsandboxed_targets');
    expect(entry?.defaultFor?.({ target_key: 'local' })).toMatchObject({ allow_unsandboxed: 1 });
    expect(eventsNamed(t.db, 'row_mac.invalid')).toEqual([]);
  });

  it('L09 AC 71: turning allowUnsandboxed off while locked is an overlay narrowing that applies at once; a signed local row a foreign connection deletes caps', async () => {
    s = await boot(t, { platform: 'win32' });
    await setUp(s);
    await restart({ platform: 'win32' });
    t.db.write((tx) =>
      s?.vault.narrowCovered(tx, 'unsandboxed_targets', 'local', 'allow_unsandboxed', 0, P),
    );
    const local = { target_key: 'local', allow_unsandboxed: 1, ack_at: null, ack_source: null };
    expect(s.rowMac.reader.effective('unsandboxed_targets', local)).toMatchObject({
      allow_unsandboxed: 0,
    });
    await unlock(s);
    expect(
      t.db.conn.prepare('select target_key, allow_unsandboxed, mac from unsandboxed_targets').all(),
    ).toEqual([
      { target_key: 'local', allow_unsandboxed: 0, mac: expect.stringMatching(/^vk_/) as unknown },
    ]);
    expect(eventsNamed(t.db, 'row_mac.invalid')).toEqual([]);
    t.db.conn.prepare('delete from unsandboxed_targets').run();
    await restart({ platform: 'win32' });
    await unlock(s);
    expect(eventsNamed(t.db, 'row_mac.invalid')).toEqual([
      expect.objectContaining({ table: 'unsandboxed_targets', id: 'local', cause: 'deleted' }),
    ]);
    expect(s.rowMac.reader.capAtAsk()).toBe(true);
  });

  it('R104: a database whose covered rows predate the row MAC is sealed once at boot and its first unlock signs them with no report', async () => {
    insertAgent(t.db, 'agt_1', 'unsigned', 'full-access');
    insertRule(t.db, 'rul_allow', 'allow');
    insertRule(t.db, 'rul_ask', 'ask');
    s = await boot(t);
    expect(count(`select count(*) from kernel_meta where key = '${SEAL_MARKER_KEY}'`)).toBe(1);
    expect(t.db.conn.prepare('select id from guardrail_rules').pluck().all()).toEqual(['rul_ask']);
    expect(count('select perm_mode from agents')).toBe('ask');
    await setUp(s);
    expect(count('select perm_mac from agents')).toMatch(/^vk_/);
    expect(eventsNamed(t.db, 'row_mac.invalid')).toEqual([]);
    expect(s.rowMac.reader.capAtAsk()).toBe(false);
    // The marker stays: a later boot never seals again.
    insertRule(t.db, 'rul_late', 'allow');
    await restart();
    expect(t.db.conn.prepare('select id from guardrail_rules order by id').pluck().all()).toEqual([
      'rul_ask',
      'rul_late',
    ]);
  });

  it('R104: on macOS a Keychain anchor that already exists with the marker gone seals nothing; a row added meanwhile is reported, not sealed', async () => {
    const anchor = fakeAnchor();
    const bridge = anchorBridge(anchor);
    s = await settle(boot(t, { platform: 'darwin', bridge }));
    await settle(setUp(s));
    t.db.conn.prepare(`delete from kernel_meta where key = '${SEAL_MARKER_KEY}'`).run();
    insertRule(t.db, 'rul_allow', 'allow');
    s.close();
    s = await settle(boot(t, { platform: 'darwin', bridge }));
    expect(count(`select count(*) from kernel_meta where key = '${SEAL_MARKER_KEY}'`)).toBe(0);
    await settle(unlock(s));
    expect(count('select count(*) from guardrail_rules')).toBe(0);
    expect(eventsNamed(t.db, 'row_mac.invalid')).toEqual([
      expect.objectContaining({ table: 'guardrail_rules', id: 'rul_allow', cause: 'inserted' }),
    ]);
  });

  it('R5840: on macOS a first start that ends after the Keychain write goes on at the next one', async () => {
    const inner = fakeAnchor();
    let ended = false;
    const anchor: FakeAnchorLike = {
      read: () => inner.read(),
      async write(value) {
        const written = await inner.write(value);
        if (ended) return written;
        ended = true;
        throw new Error('the Core ended here');
      },
      delete: () => inner.delete(),
    };
    const bridge = anchorBridge(anchor);
    s = await settle(boot(t, { platform: 'darwin', bridge }));
    expect(count(`select count(*) from kernel_meta where key = '${SEAL_MARKER_KEY}'`)).toBe(0);
    s.close();
    s = await settle(boot(t, { platform: 'darwin', bridge }));
    await settle(setUp(s));
    expect(count(`select count(*) from kernel_meta where key = '${SEAL_MARKER_KEY}'`)).toBe(1);
    expect(eventsNamed(t.db, 'row_mac.invalid')).toEqual([]);
    expect(s.rowMac.reader.capAtAsk()).toBe(false);
  });

  it('L03 §5.2: vault.reset seals the covered rows (allow rules gone, ask rules kept) and its first load reports nothing', async () => {
    s = await boot(t, { keyWrapper: testKeyWrapper() });
    await setUp(s);
    insertRule(t.db, 'rul_allow', 'allow');
    insertRule(t.db, 'rul_ask', 'ask');
    await restart({ keyWrapper: testKeyWrapper(), bridge: anchorBridge(null, () => true) });
    expect(s.vault.state()).toBe('locked');
    await s.vault.reset(P);
    await s.rowMac.load();
    expect(t.db.conn.prepare('select id from guardrail_rules').pluck().all()).toEqual(['rul_ask']);
    expect(count("select mac from guardrail_rules where id = 'rul_ask'")).toMatch(/^vk_/);
    expect(eventsNamed(t.db, 'row_mac.invalid')).toEqual([]);
    expect(s.rowMac.reader.capAtAsk()).toBe(false);
  });

  /** A vault with a passphrase on a Mac, with a rule of each kind, closed again. */
  async function lockedOnMac(anchor: FakeAnchorLike, faults?: FaultPoints) {
    const options = { platform: 'darwin', keyWrapper: testKeyWrapper() };
    s = await settle(boot(t, { ...options, bridge: anchorBridge(anchor) }));
    await settle(setUp(s));
    for (const [id, effect] of [
      ['rul_allow', 'allow'],
      ['rul_ask', 'ask'],
    ] as const)
      await settle(
        signedWrite(s, t.db, 'guardrail_rules', ruleRow(id, effect), (_c, mac) =>
          insertRule(t.db, id, effect, mac),
        ),
      );
    s.close();
    s = await settle(
      boot(t, { ...options, bridge: anchorBridge(anchor), ...(faults ? { faults } : {}) }),
    );
    expect(s.vault.state()).toBe('locked');
    return s;
  }
  const rules = () => t.db.conn.prepare('select id from guardrail_rules order by id').pluck().all();

  it('L03 §5.2: on macOS vault.reset tells the Keychain first, and its first load reports nothing', async () => {
    const vault = await lockedOnMac(fakeAnchor());
    await settle(vault.vault.reset(P));
    expect(await settle(vault.rowMac.load())).not.toBe('full_failure');
    expect(rules()).toEqual(['rul_ask']);
    expect(count("select mac from guardrail_rules where id = 'rul_ask'")).toMatch(/^vk_/);
    expect(eventsNamed(t.db, 'row_mac.invalid')).toEqual([]);
    expect(vault.rowMac.integrity.view()).toMatchObject({ resets: [], anchorUnconfirmed: null });
    expect(vault.rowMac.reader.capAtAsk()).toBe(false);
  });

  it('L03 §5.2: a reset that ends between the Keychain and the database changes nothing', async () => {
    const anchor = fakeAnchor();
    const vault = await lockedOnMac(anchor, recordingFaults(['rowMac.afterStep1']));
    await expect(settle(vault.vault.reset(P))).rejects.toThrow('injected fault');
    vault.close();
    s = await settle(boot(t, { platform: 'darwin', bridge: anchorBridge(anchor) }));
    await settle(unlock(s));
    expect(rules()).toEqual(['rul_allow', 'rul_ask']);
    expect(eventsNamed(t.db, 'row_mac.invalid')).toEqual([]);
    expect(s.rowMac.reader.capAtAsk()).toBe(false);
  });

  it('L03 §5.2: a Keychain that refuses at a reset leaves the rows for the confirmation', async () => {
    const anchor = fakeAnchor();
    const refuse = () => Promise.reject(new KodaError('core.internal'));
    let refuses = false;
    const vault = await lockedOnMac({
      read: () => (refuses ? refuse() : anchor.read()),
      write: (value) => (refuses ? refuse() : anchor.write(value)),
      delete: () => anchor.delete(),
    });
    refuses = true;
    await settle(vault.vault.reset(P));
    expect(vault.vault.state()).toBe('unlocked');
    expect(await settle(vault.rowMac.load())).toBe('anchor_unconfirmed');
    expect(rules()).toEqual(['rul_ask']);
    expect(vault.rowMac.reader.capAtAsk()).toBe(true);
  });

  it('L03 §5.2: a reset replaces an anchor in the Keychain that Koda may not read', async () => {
    const anchor = fakeAnchor();
    let foreign = false;
    const vault = await lockedOnMac({
      read: () => (foreign ? Promise.reject(new KodaError('core.internal')) : anchor.read()),
      async write(value) {
        foreign = false;
        return anchor.write(value);
      },
      delete: () => anchor.delete(),
    });
    foreign = true;
    await settle(vault.vault.reset(P));
    await settle(vault.rowMac.load());
    expect(eventsNamed(t.db, 'row_mac.invalid')).toEqual([]);
    expect(vault.rowMac.reader.capAtAsk()).toBe(false);
  });
});
