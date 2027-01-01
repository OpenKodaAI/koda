import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { migratedTestDb, type MigratedTestDb } from '../../db/testing';
import type { Secrets } from '../create-secrets';
import { readState } from './state';
import {
  boot,
  eventsNamed,
  insertAgent,
  insertRule,
  ruleRow,
  seedBootFacts,
  setUp,
  signedWrite,
  unlock,
} from './test-harness';

/** L03 §5.14 lifecycle: seed, verification at load, resets and the cap (L09 §5.19, L10 §2). */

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

async function restart(): Promise<Secrets> {
  s?.close();
  s = await boot(t);
  return s;
}

const macOf = (table: string, where = '1 = 1', column = 'mac') =>
  t.db.conn.prepare(`select ${column} from ${table} where ${where}`).pluck().all() as string[];

describe('row MAC lifecycle (L03 §5.14)', () => {
  it('L03 AC 30: a fresh database is sealed, keeps its seeded budgets, applies no allow rule, and verifies after the first unlock with no report', async () => {
    s = await boot(t);
    insertRule(t.db, 'rul_allow', 'allow');
    // Locked: no grant row applies, seeded budgets do.
    expect(s.rowMac.reader.effective('guardrail_rules', ruleRow('rul_allow', 'allow'))).toBeNull();
    expect(s.rowMac.reader.capAtAsk()).toBe(true);
    t.db.conn.prepare('delete from guardrail_rules').run();

    await setUp(s); // the unlock's load is the reset case: it signs every sealed row
    expect(t.db.conn.prepare('select mac from guardrail_state').pluck().get()).toMatch(/^vk_/);
    expect(macOf('budgets').every((m) => m.startsWith('vk_'))).toBe(true);
    expect(macOf('egress_hosts').every((m) => m.startsWith('vk_'))).toBe(true);
    expect(eventsNamed(t.db, 'row_mac.invalid')).toEqual([]);
    // Re-signing alone changes no decision: the guardrails topic is not published.
    const topics = t.db.conn.prepare("select count(*) from change_feed where topic = 'guardrails'");
    expect(topics.pluck().get()).toBe(0);
    expect(s.rowMac.integrity.view()).toEqual({
      reviewPending: false,
      resets: [],
      anchorUnconfirmed: null,
    });
    expect(s.rowMac.reader.capAtAsk()).toBe(false);

    // The next load verifies everything and changes nothing.
    const before = readState(t.db.conn).epoch;
    await restart();
    await unlock(s);
    expect(s.rowMac.integrity.status()).toBe('verified');
    expect(readState(t.db.conn).epoch).toBe(before);
  });

  it('L10 AC 26 / L03 AC 30: an agents row edited to full-access, perm_send = 1, unsigned boots as ask / 0, signed, with one report and every mode capped', async () => {
    s = await boot(t);
    await setUp(s);
    insertAgent(t.db, 'agt_1');
    await s.rowMac.load(); // inserted at its defaults while locked: debug only
    expect(eventsNamed(t.db, 'row_mac.invalid')).toEqual([]);
    expect(macOf('agents', '1 = 1', 'perm_mac')[0]).toMatch(/^vk_/);

    t.db.conn
      .prepare("update agents set perm_mode = 'full-access', perm_send = 1, perm_mac = 'unsigned'")
      .run();
    await restart();
    await unlock(s);
    const row = t.db.conn.prepare('select perm_mode, perm_send, perm_mac from agents').get() as {
      perm_mode: string;
      perm_send: number;
      perm_mac: string;
    };
    expect(row.perm_mode).toBe('ask');
    expect(row.perm_send).toBe(0);
    expect(row.perm_mac).toMatch(/^vk_/);
    const reports = eventsNamed(t.db, 'row_mac.invalid');
    expect(reports).toHaveLength(1);
    expect(reports[0]).toMatchObject({
      table: 'agents',
      id: 'agt_1',
      cause: 'unsigned',
      found: { perm_mode: 'full-access', perm_send: 1 },
    });
    expect(s.rowMac.integrity.view().reviewPending).toBe(true);
    expect(s.rowMac.reader.capAtAsk()).toBe(true);
    const topics = t.db.conn.prepare("select count(*) from change_feed where topic = 'guardrails'");
    expect(topics.pluck().get()).toBeGreaterThan(0);
  });

  it('L10 AC 26: copying back an older validly signed agents row (lower version than row_versions) fails verification', async () => {
    s = await boot(t);
    await setUp(s);
    insertAgent(t.db, 'agt_1');
    await s.rowMac.load();
    await signedWrite(
      s,
      t.db,
      'agents',
      {
        id: 'agt_1',
        perm_mode: 'full-access',
        perm_send: 0,
        perm_spend: 0,
        perm_delete: 0,
        perm_publish: 0,
        perm_audience: 'only-me',
        external_memory: 'off',
        external_knowledge: 0,
        external_runtime_acks: '[]',
        fallback_allow_crossing: 0,
        output_dir: '',
        restrict_to_output_dir: 1,
        extra_dirs: '[]',
      },
      (conn, mac) => {
        conn
          .prepare("update agents set perm_mode = 'full-access', perm_mac = ? where id = 'agt_1'")
          .run(mac);
      },
    );
    const old = t.db.conn.prepare('select perm_mode, perm_mac from agents').get() as {
      perm_mode: string;
      perm_mac: string;
    };
    await signedWrite(
      s,
      t.db,
      'agents',
      {
        id: 'agt_1',
        perm_mode: 'ask',
        perm_send: 0,
        perm_spend: 0,
        perm_delete: 0,
        perm_publish: 0,
        perm_audience: 'only-me',
        external_memory: 'off',
        external_knowledge: 0,
        external_runtime_acks: '[]',
        fallback_allow_crossing: 0,
        output_dir: '',
        restrict_to_output_dir: 1,
        extra_dirs: '[]',
      },
      (conn, mac) => {
        conn
          .prepare("update agents set perm_mode = 'ask', perm_mac = ? where id = 'agt_1'")
          .run(mac);
      },
    );
    // A foreign connection writes the wider copy back with its old, valid MAC.
    t.db.conn
      .prepare('update agents set perm_mode = ?, perm_mac = ?')
      .run(old.perm_mode, old.perm_mac);
    await restart();
    await unlock(s);
    expect(t.db.conn.prepare('select perm_mode from agents').pluck().get()).toBe('ask');
    expect(eventsNamed(t.db, 'row_mac.invalid')[0]).toMatchObject({
      table: 'agents',
      cause: 'replayed',
    });
    expect(s.rowMac.integrity.view().reviewPending).toBe(true);
  });

  it('L03 AC 26 / L09 AC 37: an allow rule inserted without a valid MAC is deleted before any decision, never signed, and listed with its found values; an ask rule is kept and signed', async () => {
    s = await boot(t);
    await setUp(s);
    insertRule(t.db, 'rul_allow', 'allow');
    insertRule(t.db, 'rul_bad', 'allow', 'vk_01J0000000000000000000000A:9:' + 'A'.repeat(43) + '=');
    insertRule(t.db, 'rul_ask', 'ask');
    await restart();
    // Before the unlock's load nothing grants.
    expect(s.rowMac.reader.effective('guardrail_rules', ruleRow('rul_allow', 'allow'))).toBeNull();
    await unlock(s);
    const ids = t.db.conn.prepare('select id, mac from guardrail_rules order by id').all() as {
      id: string;
      mac: string;
    }[];
    expect(ids.map((r) => r.id)).toEqual(['rul_ask']);
    expect(ids[0]?.mac).toMatch(/^vk_/);
    const reports = eventsNamed(t.db, 'row_mac.invalid');
    expect(reports.map((r) => [r.id, r.cause, r.action])).toEqual([
      // L03 AC 26: rows with no recorded version are `inserted`, whatever their MAC shows.
      ['rul_allow', 'inserted', 'removed'],
      ['rul_bad', 'inserted', 'removed'],
    ]);
    expect(eventsNamed(t.db, 'guardrails.integrity_failed')).toHaveLength(2);
    // L09 AC 69: the integrity surface has exactly its three keys and lists the reset rows.
    const view = s.rowMac.integrity.view();
    expect(Object.keys(view).sort()).toEqual(['anchorUnconfirmed', 'resets', 'reviewPending']);
    expect(view.resets.map((r) => r.id)).toEqual(['rul_allow', 'rul_bad']);
    expect(view.anchorUnconfirmed).toBeNull();
  });

  it('L03 AC 26: a trusted_folders row inserted by a foreign connection is deleted with one report', async () => {
    s = await boot(t);
    await setUp(s);
    t.db.conn
      .prepare(
        "insert into trusted_folders (path, granted_at, granted_by) values ('/x', 0, 'local-desktop')",
      )
      .run();
    await restart();
    await unlock(s);
    expect(t.db.conn.prepare('select count(*) from trusted_folders').pluck().get()).toBe(0);
    expect(eventsNamed(t.db, 'row_mac.invalid')).toEqual([
      expect.objectContaining({ table: 'trusted_folders', id: '/x', action: 'removed' }),
    ]);
  });

  it('L09 AC 37 / L03 AC 36: deleting a signed ask rule is reported deleted and caps; writing back a deleted allow rule with its old MAC deletes it again', async () => {
    s = await boot(t);
    await setUp(s);
    await signedWrite(s, t.db, 'guardrail_rules', ruleRow('rul_ask', 'ask'), (_c, mac) =>
      insertRule(t.db, 'rul_ask', 'ask', mac),
    );
    await signedWrite(s, t.db, 'guardrail_rules', ruleRow('rul_allow', 'allow'), (_c, mac) =>
      insertRule(t.db, 'rul_allow', 'allow', mac),
    );
    const oldMac = t.db.conn
      .prepare("select mac from guardrail_rules where id = 'rul_allow'")
      .pluck()
      .get() as string;
    // The user deletes the allow rule (signed delete).
    const ticket = await s.vault.prepareCovered([
      { table: 'guardrail_rules', key: 'rul_allow', op: 'delete' },
    ]);
    t.db.write((tx) => {
      tx.conn.prepare("delete from guardrail_rules where id = 'rul_allow'").run();
      s?.vault.applyCovered(tx, ticket);
    });
    // A foreign connection deletes the ask rule and writes the allow rule back.
    t.db.conn.prepare("delete from guardrail_rules where id = 'rul_ask'").run();
    insertRule(t.db, 'rul_allow', 'allow', oldMac);
    await restart();
    await unlock(s);
    expect(t.db.conn.prepare('select count(*) from guardrail_rules').pluck().get()).toBe(0);
    const reports = eventsNamed(t.db, 'row_mac.invalid');
    expect(reports).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ id: 'rul_ask', cause: 'deleted' }),
        expect.objectContaining({ id: 'rul_allow', cause: 'replayed', action: 'removed' }),
      ]),
    );
    expect(s.rowMac.reader.capAtAsk()).toBe(true);
  });

  it('L09 AC 37: a budgets row with a bad mac takes the lower of its found limit and the seeded default', async () => {
    s = await boot(t);
    await setUp(s);
    t.db.conn
      .prepare(
        "update budgets set limit_micro_usd = 99000000, mac = 'vk_x:1:AA==' where scope = 'run'",
      )
      .run();
    t.db.conn
      .prepare(
        "update budgets set limit_micro_usd = 1000000, mac = 'unsigned' where scope = 'agent-day'",
      )
      .run();
    await restart();
    await unlock(s);
    const limits = t.db.conn
      .prepare('select scope, limit_micro_usd from budgets order by scope')
      .all();
    expect(limits).toEqual([
      { scope: 'agent-day', limit_micro_usd: 1_000_000 },
      { scope: 'run', limit_micro_usd: 5_000_000 },
    ]);
    expect(macOf('budgets').every((m) => m.startsWith('vk_'))).toBe(true);
  });

  it('L03 AC 43: an import shape without the reset marker is a full failure (grants deleted, cap, one report per row)', async () => {
    s = await boot(t);
    await setUp(s);
    await signedWrite(s, t.db, 'guardrail_rules', ruleRow('rul_ask', 'ask'), (_c, mac) =>
      insertRule(t.db, 'rul_ask', 'ask', mac),
    );
    await signedWrite(s, t.db, 'guardrail_rules', ruleRow('rul_allow', 'allow'), (_c, mac) =>
      insertRule(t.db, 'rul_allow', 'allow', mac),
    );
    // A foreign connection forges the import shape: everything unsigned, versions emptied.
    for (const table of ['guardrail_rules', 'budgets', 'egress_hosts']) {
      t.db.conn.prepare(`update ${table} set mac = 'unsigned'`).run();
    }
    t.db.conn
      .prepare("update guardrail_state set mac = 'unsigned', epoch = 0, row_versions = '{}'")
      .run();
    await restart();
    await unlock(s);
    expect(t.db.conn.prepare('select id from guardrail_rules').pluck().all()).toEqual(['rul_ask']);
    const reports = eventsNamed(t.db, 'row_mac.invalid');
    expect(reports.some((r) => r.table === 'guardrail_rules' && r.id === 'rul_ask')).toBe(true);
    expect(reports.some((r) => r.table === 'guardrail_state')).toBe(true);
    expect(s.rowMac.integrity.view().reviewPending).toBe(true);
  });

  it('L03 AC 43: copying an allow rule back with its old MAC and setting guardrail_state.mac to unsigned deletes the rule and caps', async () => {
    s = await boot(t);
    await setUp(s);
    await signedWrite(s, t.db, 'guardrail_rules', ruleRow('rul_allow', 'allow'), (_c, mac) =>
      insertRule(t.db, 'rul_allow', 'allow', mac),
    );
    const oldMac = t.db.conn.prepare('select mac from guardrail_rules').pluck().get() as string;
    const ticket = await s.vault.prepareCovered([
      { table: 'guardrail_rules', key: 'rul_allow', op: 'delete' },
    ]);
    t.db.write((tx) => {
      tx.conn.prepare('delete from guardrail_rules').run();
      s?.vault.applyCovered(tx, ticket);
    });
    insertRule(t.db, 'rul_allow', 'allow', oldMac);
    t.db.conn.prepare("update guardrail_state set mac = 'unsigned'").run();
    await restart();
    await unlock(s);
    expect(t.db.conn.prepare('select count(*) from guardrail_rules').pluck().get()).toBe(0);
    expect(s.rowMac.reader.capAtAsk()).toBe(true);
  });

  it('L09 AC 53: a guardrails.denylistExtra row signed as ["~/secret"] and edited to [] is reset to the narrower, caps, and is listed for review with no accept', async () => {
    s = await boot(t);
    await setUp(s);
    const row = { key: 'guardrails.denylistExtra', value: '["~/secret"]' };
    await signedWrite(s, t.db, 'settings', row, (conn, mac) => {
      conn
        .prepare(
          "insert into settings (key, value, updated_at, updated_by, mac) values (?, ?, 0, 'local-desktop', ?)",
        )
        .run(row.key, row.value, mac);
    });
    t.db.conn
      .prepare("update settings set value = '[]' where key = 'guardrails.denylistExtra'")
      .run();
    await restart();
    await unlock(s);
    const stored = t.db.conn
      .prepare("select value, mac from settings where key = 'guardrails.denylistExtra'")
      .get() as { value: string; mac: string };
    expect(stored.value).toBe('[]');
    expect(stored.mac).toMatch(/^vk_/);
    expect(s.rowMac.integrity.view()).toMatchObject({
      reviewPending: true,
      resets: [{ table: 'settings', id: 'guardrails.denylistExtra', cause: 'mac_mismatch' }],
    });
    // Review clears the cap and the list; nothing is re-signed as found.
    await s.rowMac.review({ reviewed: true });
    expect(s.rowMac.integrity.view()).toEqual({
      reviewPending: false,
      resets: [],
      anchorUnconfirmed: null,
    });
    expect(s.rowMac.reader.capAtAsk()).toBe(false);
  });

  it('L03 AC 32 (settings half): a guardrails.* setting changed without a valid MAC is reset to the narrower of found and default with one report', async () => {
    s = await boot(t);
    await setUp(s);
    t.db.conn
      .prepare(
        "insert into settings (key, value, updated_at, updated_by) values ('guardrails.limits.identicalCalls', '9', 0, 'local-desktop')",
      )
      .run();
    await restart();
    await unlock(s);
    expect(
      t.db.conn
        .prepare("select value from settings where key = 'guardrails.limits.identicalCalls'")
        .pluck()
        .get(),
    ).toBe('3');
    expect(eventsNamed(t.db, 'row_mac.invalid')).toEqual([
      expect.objectContaining({
        table: 'settings',
        id: 'guardrails.limits.identicalCalls',
        action: 'reset_to_default',
      }),
    ]);
  });

  it('L03 AC 59: with the vault locked an ask rule applies, an allow rule does not, and modes stay capped', async () => {
    s = await boot(t);
    await setUp(s);
    await signedWrite(s, t.db, 'guardrail_rules', ruleRow('rul_ask', 'ask'), (_c, mac) =>
      insertRule(t.db, 'rul_ask', 'ask', mac),
    );
    await signedWrite(s, t.db, 'guardrail_rules', ruleRow('rul_allow', 'allow'), (_c, mac) =>
      insertRule(t.db, 'rul_allow', 'allow', mac),
    );
    await restart(); // passphrase vault: locked after a restart
    expect(s.vault.state()).toBe('locked');
    expect(s.rowMac.reader.effective('guardrail_rules', ruleRow('rul_ask', 'ask'))).not.toBeNull();
    expect(s.rowMac.reader.effective('guardrail_rules', ruleRow('rul_allow', 'allow'))).toBeNull();
    expect(s.rowMac.reader.capAtAsk()).toBe(true);
    expect(s.rowMac.reader.grantsApply()).toBe(false);
  });
});
