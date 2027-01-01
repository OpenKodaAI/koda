import { afterEach, describe, expect, it } from 'vitest';
import { migratedTestDb, type MigratedTestDb } from '../../db/testing';
import { canonicalRow, derivedSelect, keyOf, macColumnOf } from '../covered-rows';
import type { Secrets } from '../create-secrets';
import { boot, epoch, insertRule, seedBootFacts, setUp, signedWrite } from './test-harness';
import type { Row } from './types';

/**
 * adv-m3 round 2 tools N9 (L03 §5.14 "Verification at each read"): a covered row this process
 * verified or signed and that is then deleted outside a covered write must not widen. A reader
 * that finds it absent reads its last verified values (budget, `guardrails.*` setting, `ask`
 * rule, `unsandboxed_targets`), signals unverified (cap at `ask`, the load runs again) and the
 * load restores and reports it. A row whose absence only narrows (an egress host, a tool
 * override, an agent, the R102 consents) is reported and stays absent.
 */

let t: MigratedTestDb | undefined;
let s: Secrets | undefined;
afterEach(() => {
  s?.close();
  t?.close();
  s = undefined;
  t = undefined;
});

async function start(platform = 'linux') {
  t = migratedTestDb();
  seedBootFacts(t.db);
  s = await boot(t, { platform });
  await setUp(s);
  return { t, s };
}

function stored(secrets: Secrets, db: MigratedTestDb, table: string, key: string): Row | undefined {
  const entry = secrets.coveredRows.get(table);
  if (!entry) throw new Error(table);
  return db.db.conn
    .prepare(
      `select t.*${derivedSelect(entry)} from ${table} t where t.${entry.key[0] ?? 'id'} = ?`,
    )
    .get(key) as Row | undefined;
}

/** The owner's signed write of `values` on the row under `key`. */
async function ownerWrite(
  secrets: Secrets,
  db: MigratedTestDb,
  table: string,
  key: string,
  values: Row,
) {
  const entry = secrets.coveredRows.get(table);
  const found = stored(secrets, db, table, key);
  if (!entry || !found) throw new Error(`${table} ${key}`);
  const row = { ...found, ...values };
  expect(keyOf(entry, row)).toBe(key);
  await signedWrite(secrets, db.db, table, row, (conn, mac) => {
    const sets = Object.keys(values).map((c) => `${c} = ?`);
    conn
      .prepare(
        `update ${table} set ${[...sets, `${macColumnOf(entry)} = ?`].join(', ')} where ${
          entry.key[0] ?? 'id'
        } = ?`,
      )
      .run(...Object.values(values), mac, key);
  });
}

/** A delete as any process that can open `koda.db` would make it. */
function foreignDelete(secrets: Secrets, db: MigratedTestDb, table: string, key: string) {
  const entry = secrets.coveredRows.get(table);
  if (!entry) throw new Error(table);
  db.db.conn.prepare(`delete from ${table} where ${entry.key[0] ?? 'id'} = ?`).run(key);
}

function verified(secrets: Secrets, db: MigratedTestDb, table: string, key: string): boolean {
  const entry = secrets.coveredRows.get(table);
  const row = stored(secrets, db, table, key);
  if (!entry || !row) return false;
  return secrets.vault.verifyRowMac(table, key, canonicalRow(entry, row), String(row.mac));
}

const resetsOf = (secrets: Secrets) => secrets.rowMac.integrity.view().resets;

describe('a covered row deleted after unlock does not widen (round 2 tools N9)', () => {
  it('budgets: a lowered seeded budget keeps limiting, and the load restores it lowered', async () => {
    const { t, s } = await start();
    const key = 'bud_00000000000000000000000001';
    await ownerWrite(s, t, 'budgets', key, { limit_micro_usd: 1_000_000 });
    foreignDelete(s, t, 'budgets', key);
    const missing = s.rowMac.reader.missing('budgets');
    expect(missing).toEqual([expect.objectContaining({ id: key, limit_micro_usd: 1_000_000 })]);
    expect(s.rowMac.reader.capAtAsk()).toBe(true);
    await s.rowMac.load();
    // Restored at its last verified value (not re-seeded at the wider 5 USD), signed, reported.
    expect(stored(s, t, 'budgets', key)).toMatchObject({
      limit_micro_usd: 1_000_000,
      scope: 'run',
    });
    expect(verified(s, t, 'budgets', key)).toBe(true);
    expect(resetsOf(s)).toEqual([{ table: 'budgets', id: key, cause: 'deleted' }]);
    expect(s.rowMac.reader.missing('budgets')).toEqual([]);
  });

  it('a restored budget and a pending narrowing merge into one signed insert', async () => {
    const { t, s } = await start();
    const key = 'bud_00000000000000000000000001';
    await ownerWrite(s, t, 'budgets', key, { limit_micro_usd: 1_000_000 });
    t.db.write((tx) =>
      s.vault.narrowCovered(tx, 'budgets', key, 'limit_micro_usd', 500_000, 'system'),
    );
    foreignDelete(s, t, 'budgets', key);
    await s.rowMac.load();
    expect(stored(s, t, 'budgets', key)).toMatchObject({ limit_micro_usd: 500_000 });
    expect(verified(s, t, 'budgets', key)).toBe(true);
  });

  it('a narrowing just signed by the merge is the reference for a subsequent deletion', async () => {
    const { t, s } = await start();
    const key = 'bud_00000000000000000000000001';
    t.db.write((tx) =>
      s.vault.narrowCovered(tx, 'budgets', key, 'limit_micro_usd', 500_000, 'system'),
    );
    await s.rowMac.load();
    expect(stored(s, t, 'budgets', key)).toMatchObject({ limit_micro_usd: 500_000 });
    foreignDelete(s, t, 'budgets', key);
    expect(s.rowMac.reader.missing('budgets')).toEqual([
      expect.objectContaining({ limit_micro_usd: 500_000 }),
    ]);
    await s.rowMac.load();
    expect(stored(s, t, 'budgets', key)).toMatchObject({ limit_micro_usd: 500_000 });
  });

  it('keeps the last restrictions and reports a missing singleton through full failure', async () => {
    const { t, s } = await start();
    const id = 'bud_00000000000000000000000001';
    await ownerWrite(s, t, 'budgets', id, { limit_micro_usd: 1_000_000 });
    const before = epoch(t.db);
    foreignDelete(s, t, 'guardrail_state', '1');
    foreignDelete(s, t, 'budgets', id);
    expect(s.rowMac.reader.capAtAsk()).toBe(true);
    expect(s.rowMac.reader.missing('budgets')).toEqual([
      expect.objectContaining({ id, limit_micro_usd: 1_000_000 }),
    ]);
    await s.rowMac.load();
    expect(epoch(t.db)).toBeGreaterThan(before);
    expect(stored(s, t, 'budgets', id)).toMatchObject({ limit_micro_usd: 1_000_000 });
    expect(verified(s, t, 'budgets', id)).toBe(true);
    expect(resetsOf(s)).toContainEqual({ table: 'guardrail_state', id: '1', cause: 'deleted' });
    expect(resetsOf(s)).toContainEqual({ table: 'budgets', id, cause: 'deleted' });
    expect(await s.rowMac.load()).toBe('verified');
  });

  it('a pending kill overlay survives a missing state row and an unlocked repair', async () => {
    const { t, s } = await start();
    t.db.write((tx) =>
      s.vault.narrowCovered(tx, 'guardrail_state', '1', 'kill_engaged', 1, 'system'),
    );
    foreignDelete(s, t, 'guardrail_state', '1');
    await s.rowMac.load();
    expect(stored(s, t, 'guardrail_state', '1')).toMatchObject({
      kill_engaged: 1,
      review_pending: 1,
    });
  });

  it('the second failure within one second gets a trailing repair without another read', async () => {
    const { t, s } = await start();
    const id = 'bud_00000000000000000000000001';
    await ownerWrite(s, t, 'budgets', id, { limit_micro_usd: 1_000_000 });
    foreignDelete(s, t, 'budgets', id);
    s.rowMac.reader.missing('budgets');
    await s.rowMac.load();
    await s.rowMac.review({ reviewed: true });
    foreignDelete(s, t, 'budgets', id);
    s.rowMac.reader.missing('budgets');
    expect(s.rowMac.reader.capAtAsk()).toBe(true);
    t.clock.advance(1_001);
    await expect
      .poll(() => stored(s, t, 'budgets', id))
      .toMatchObject({ limit_micro_usd: 1_000_000 });
    expect(resetsOf(s)).toContainEqual({ table: 'budgets', id, cause: 'deleted' });
  });

  it('detects replacement of the state MAC even if all visible flags remain unchanged', async () => {
    const { t, s } = await start();
    expect(s.rowMac.reader.capAtAsk()).toBe(false);
    t.db.conn.prepare("update guardrail_state set mac = 'unsigned'").run();
    expect(s.rowMac.reader.capAtAsk()).toBe(true);
    await expect
      .poll(() => resetsOf(s))
      .toContainEqual({ table: 'guardrail_state', id: '1', cause: 'unsigned' });
  });
  it('moving a row to a different scope cannot hide the signed budget from the original scope', async () => {
    const { t, s } = await start();
    const key = 'bud_00000000000000000000000001';
    await ownerWrite(s, t, 'budgets', key, { limit_micro_usd: 1_000_000 });
    t.db.conn
      .prepare("update budgets set scope = 'workspace-month', limit_tokens = null where id = ?")
      .run(key);
    expect(s.rowMac.reader.missing('budgets')).toEqual([
      expect.objectContaining({ id: key, scope: 'run', limit_micro_usd: 1_000_000 }),
    ]);
    await s.rowMac.load();
    expect(stored(s, t, 'budgets', key)).toMatchObject({
      scope: 'run',
      limit_micro_usd: 1_000_000,
    });
  });

  it('settings: a guardrails.* value deleted reads as its last value, then is restored', async () => {
    const { t, s } = await start();
    const key = 'guardrails.denylistExtra';
    t.db.conn
      .prepare(
        "insert into settings (key, value, updated_at, updated_by) values (?, '[]', 0, 'local-desktop')",
      )
      .run(key);
    await ownerWrite(s, t, 'settings', key, { value: '["~/secret"]' });
    foreignDelete(s, t, 'settings', key);
    // Absent reads as the default ([]) narrowed by the last verified value.
    expect(s.rowMac.reader.absent('settings', { key, value: '[]' })).toMatchObject({
      value: '["~/secret"]',
    });
    expect(s.rowMac.reader.capAtAsk()).toBe(true);
    await s.rowMac.load();
    expect(stored(s, t, 'settings', key)).toMatchObject({ value: '["~/secret"]' });
    expect(verified(s, t, 'settings', key)).toBe(true);
  });

  it('guardrail_rules: a deleted ask rule keeps applying and is restored', async () => {
    const { t, s } = await start();
    insertRule(t.db, 'rul_ask', 'ask');
    await ownerWrite(s, t, 'guardrail_rules', 'rul_ask', { enabled: 1 });
    foreignDelete(s, t, 'guardrail_rules', 'rul_ask');
    expect(s.rowMac.reader.missing('guardrail_rules')).toEqual([
      expect.objectContaining({ id: 'rul_ask', effect: 'ask', matcher: '{"kind":"tool"}' }),
    ]);
    await s.rowMac.load();
    expect(stored(s, t, 'guardrail_rules', 'rul_ask')).toMatchObject({ effect: 'ask' });
    expect(verified(s, t, 'guardrail_rules', 'rul_ask')).toBe(true);
  });

  it('guardrail_rules: a deleted allow rule is not brought back (its absence only narrows)', async () => {
    const { t, s } = await start();
    insertRule(t.db, 'rul_allow', 'allow');
    await ownerWrite(s, t, 'guardrail_rules', 'rul_allow', { enabled: 1 });
    foreignDelete(s, t, 'guardrail_rules', 'rul_allow');
    expect(s.rowMac.reader.missing('guardrail_rules')).toEqual([]);
    expect(s.rowMac.reader.capAtAsk()).toBe(true);
    await s.rowMac.load();
    expect(stored(s, t, 'guardrail_rules', 'rul_allow')).toBeUndefined();
    expect(resetsOf(s)).toEqual([{ table: 'guardrail_rules', id: 'rul_allow', cause: 'deleted' }]);
  });

  it('unsandboxed_targets (win32): a deleted "keep the sandbox" row does not fall back to allowed', async () => {
    const { t, s } = await start('win32');
    t.db.conn
      .prepare(
        "insert into unsandboxed_targets (target_key, allow_unsandboxed) values ('local', 1)",
      )
      .run();
    await ownerWrite(s, t, 'unsandboxed_targets', 'local', { allow_unsandboxed: 0 });
    foreignDelete(s, t, 'unsandboxed_targets', 'local');
    const dflt = { target_key: 'local', allow_unsandboxed: 1, ack_at: null, ack_source: null };
    expect(s.rowMac.reader.absent('unsandboxed_targets', dflt)).toMatchObject({
      allow_unsandboxed: 0,
    });
    await s.rowMac.load();
    expect(stored(s, t, 'unsandboxed_targets', 'local')).toMatchObject({ allow_unsandboxed: 0 });
  });

  it('unsandboxed_targets (win32): changing deny to the implicit default cannot restore access', async () => {
    const { t, s } = await start('win32');
    t.db.conn
      .prepare(
        "insert into unsandboxed_targets (target_key, allow_unsandboxed) values ('local', 0)",
      )
      .run();
    await ownerWrite(s, t, 'unsandboxed_targets', 'local', { allow_unsandboxed: 0 });
    t.db.conn
      .prepare("update unsandboxed_targets set allow_unsandboxed = 1 where target_key = 'local'")
      .run();
    const row = stored(s, t, 'unsandboxed_targets', 'local');
    expect(s.rowMac.reader.effective('unsandboxed_targets', row ?? {})).toMatchObject({
      allow_unsandboxed: 0,
    });
    await s.rowMac.load();
    expect(stored(s, t, 'unsandboxed_targets', 'local')).toMatchObject({ allow_unsandboxed: 0 });
  });

  it('deleting a wider unsandboxed target cannot reissue the acknowledgement on repair', async () => {
    const { t, s } = await start();
    t.db.conn
      .prepare(
        "insert into unsandboxed_targets (target_key, allow_unsandboxed) values ('local', 1)",
      )
      .run();
    await ownerWrite(s, t, 'unsandboxed_targets', 'local', {
      allow_unsandboxed: 1,
      ack_at: 2,
      ack_source: 'guardrails',
    });
    foreignDelete(s, t, 'unsandboxed_targets', 'local');
    expect(
      s.rowMac.reader.absent('unsandboxed_targets', {
        target_key: 'local',
        allow_unsandboxed: 0,
        ack_at: null,
        ack_source: null,
      }),
    ).toMatchObject({ allow_unsandboxed: 0, ack_at: null });
    await s.rowMac.load();
    expect(stored(s, t, 'unsandboxed_targets', 'local')).toBeUndefined();
  });

  it('egress_hosts: a deleted host is gone (narrower) and reported', async () => {
    const { t, s } = await start();
    t.db.conn
      .prepare(
        `insert into egress_hosts (id, host, class, scope, scope_id, source, created_at)
         values (1000, 'example.org', 'fetch-only', 'global', null, 'user', 0)`,
      )
      .run();
    await ownerWrite(s, t, 'egress_hosts', '1000', { class: 'fetch-only' });
    foreignDelete(s, t, 'egress_hosts', '1000');
    expect(s.rowMac.reader.missing('egress_hosts')).toEqual([]);
    expect(s.rowMac.reader.capAtAsk()).toBe(true);
    await s.rowMac.load();
    expect(stored(s, t, 'egress_hosts', '1000')).toBeUndefined();
    expect(resetsOf(s)).toEqual([{ table: 'egress_hosts', id: '1000', cause: 'deleted' }]);
  });

  it('model_defaults: a deleted singleton is seeded with crossing consent withheld', async () => {
    const { t, s } = await start();
    await ownerWrite(s, t, 'model_defaults', '1', { fallback_allow_crossing: 0 });
    foreignDelete(s, t, 'model_defaults', '1');
    expect(s.rowMac.reader.missing('model_defaults')).toEqual([]);
    expect(s.rowMac.reader.capAtAsk()).toBe(true);
    await s.rowMac.load();
    expect(stored(s, t, 'model_defaults', '1')).toMatchObject({
      fallback_model_id: null,
      fallback_allow_crossing: 0,
    });
    expect(verified(s, t, 'model_defaults', '1')).toBe(true);
    expect(resetsOf(s)).toEqual([{ table: 'model_defaults', id: '1', cause: 'deleted' }]);
  });
});
