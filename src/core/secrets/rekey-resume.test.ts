import { afterEach, describe, expect, it } from 'vitest';
import { testKeyWrapper } from '../api/testing';
import { migratedTestDb, type MigratedTestDb } from '../db/testing';
import { KodaError } from '../kernel';
import type { Secrets } from './create-secrets';
import type { SecretRow } from './secret-rows';
import { insertRule, seedBootFacts } from './row-mac/test-harness';
import { readState, stateMacValid } from './row-mac/state';
import { secretsHarness, type HarnessOptions } from './test-harness';
import type { VaultKeyWrapper } from './ports';

/** L03 §5.2, §6 "Re-key interrupted", AC 5 (adversarial review M1 #1). */

const P = 'local-desktop' as const;
const PASS = 'correct horse battery staple';
const COUNT = 250; // more than one batch of 200

let t: MigratedTestDb;
let open: Secrets[] = [];
afterEach(() => {
  for (const s of open) s.close();
  open = [];
  t.close();
});

function start(options: HarnessOptions = {}): Secrets {
  const s = secretsHarness(t, options);
  open.push(s);
  return s;
}

/** Throws at the first `rekey.afterBatch`: the Core died after one committed batch. */
function crashAfterFirstBatch(): (point: string) => void {
  let armed = true;
  return (point) => {
    if (point === 'rekey.afterBatch' && armed) {
      armed = false;
      throw new KodaError('core.internal', { detail: 'injected crash', retryable: false });
    }
  };
}

async function fill(s: Secrets): Promise<Map<string, string>> {
  const values = new Map<string, string>();
  for (let i = 0; i < COUNT; i++) {
    const value = `value-${String(i).padStart(4, '0')}-abcdefgh`;
    const out = await s.api.setSecret({ kind: 'api-key', label: `k${i}`, value }, P);
    values.set(out.value.ref, value);
  }
  return values;
}

const keyIds = () =>
  t.db.conn.prepare('select distinct key_id from secrets').pluck().all() as string[];
const statuses = () =>
  t.db.conn.prepare('select distinct status from secrets').pluck().all() as string[];
const keyRows = () =>
  t.db.conn.prepare('select id, status, retired_at from vault_keys order by created_at').all() as {
    id: string;
    status: string;
    retired_at: number | null;
  }[];

function readAll(s: Secrets, values: Map<string, string>): void {
  for (const [ref, value] of values) {
    expect(s.store.resolve(ref as `secret://${string}`)).toBe(value);
  }
}

describe('interrupted rekey (L03 §5.2, §6)', () => {
  it('keeps permission decisions restricted if the old signing key is temporarily unavailable', async () => {
    t = migratedTestDb();
    seedBootFacts(t.db);
    for (let i = 0; i < COUNT; i++) insertRule(t.db, 'rul_' + i, 'ask');
    const wrapper = testKeyWrapper();
    let s = start({ keyWrapper: wrapper, fault: crashAfterFirstBatch() });
    await s.vault.ready();
    await s.rowMac.load();
    const before = readState(t.db.conn);
    await expect(s.api.vaultRekey({}, P)).rejects.toMatchObject({ code: 'core.internal' });
    s.close();

    let calls = 0;
    s = start({
      keyWrapper: {
        ...wrapper,
        unwrap: (wrapped) =>
          ++calls === 1
            ? wrapper.unwrap(wrapped)
            : Promise.reject(new KodaError('vault.unreadable')),
      },
    });
    await s.vault.ready();
    expect((await s.api.vaultStatus()).state).toBe('unlocked');
    const status = await s.rowMac.load();
    expect(readState(t.db.conn).epoch).toBe(before.epoch);
    expect(status).toBe('pending');
    expect(s.rowMac.reader.capAtAsk()).toBe(true);
    await expect(s.vault.prepareCovered([])).rejects.toMatchObject({ code: 'vault.locked' });
    await expect(
      s.api.vaultSetup({ method: 'passphrase', passphrase: t.ids.next('vk') }, P),
    ).rejects.toMatchObject({ code: 'vault.locked' });
    await expect(s.api.vaultRekey({}, P)).rejects.toMatchObject({ code: 'vault.locked' });
    s.close();

    s = start({ keyWrapper: wrapper });
    await s.vault.ready();
    expect(await s.rowMac.load()).toBe('verified');
    expect(readState(t.db.conn).epoch).toBe(before.epoch);
    expect(s.rowMac.integrity.view().resets).toEqual([]);
  });

  it('refuses a permission modified between batches and retries with the repaired version', async () => {
    t = migratedTestDb();
    seedBootFacts(t.db);
    for (let i = 0; i < COUNT; i++) insertRule(t.db, 'rul_' + i, 'ask');
    const wrapper = testKeyWrapper();
    let changed = false;
    let s = start({
      keyWrapper: wrapper,
      fault: (point) => {
        if (point !== 'rekey.afterBatch' || changed) return;
        changed = true;
        const stale = t.db.conn
          .prepare(
            `
        update guardrail_rules set effect='allow'
        where id=(select id from guardrail_rules
          where instr(mac,(select id from vault_keys where status='retired')||':')=1 limit 1)
      `,
          )
          .run();
        expect(stale.changes).toBe(1);
      },
    });
    await s.vault.ready();
    await s.rowMac.load();
    const old = s.vault.activeKey().id;
    await expect(s.api.vaultRekey({}, P)).rejects.toMatchObject({ code: 'db.conflict' });
    expect(keyRows().find((k) => k.id === old)?.retired_at).toBeNull();
    expect(s.vault.keyFor(old) !== undefined).toBe(true);
    await s.rowMac.load();
    expect(s.rowMac.integrity.view().reviewPending).toBe(true);
    expect(
      t.db.conn.prepare("select count(*) from guardrail_rules where effect='allow'").pluck().get(),
    ).toBe(0);
    s.close();
    s = start({ keyWrapper: wrapper });
    await s.vault.ready();
    expect(await s.rowMac.load()).toBe('verified');
    expect(keyRows().find((k) => k.id === old)?.retired_at).not.toBeNull();
    expect(s.rowMac.integrity.view().reviewPending).toBe(true);
    expect(
      t.db.conn.prepare("select count(*) from guardrail_rules where effect='allow'").pluck().get(),
    ).toBe(0);
  });

  it('resumes covered batches after a crash even without secrets pointing at the old key', async () => {
    t = migratedTestDb();
    seedBootFacts(t.db);
    for (let i = 0; i < COUNT; i++) insertRule(t.db, 'rul_' + i, 'ask');
    const wrapper = testKeyWrapper();
    let s = start({ keyWrapper: wrapper, fault: crashAfterFirstBatch() });
    await s.vault.ready();
    await s.rowMac.load();
    const old = s.vault.activeKey().id;
    const before = readState(t.db.conn);
    const remaining = () =>
      Number(
        t.db.conn
          .prepare("select count(*) from guardrail_rules where instr(mac,?||':')=1")
          .pluck()
          .get(old),
      );
    expect(remaining()).toBe(COUNT);
    await expect(s.api.vaultRekey({}, P)).rejects.toMatchObject({ code: 'core.internal' });
    expect(remaining()).toBe(COUNT - 200);
    expect(keyRows().find((k) => k.id === old)?.retired_at).toBeNull();
    const meta = t.db.conn
      .prepare("select json_extract(value,'$.keyId') from kernel_meta where key='guardrail.anchor'")
      .pluck()
      .get();
    expect(meta).toBe(s.vault.activeKey().id);
    expect(stateMacValid(readState(t.db.conn), s.vault.keyFor)).toBe(true);
    expect(await s.rowMac.load()).toBe('verified');
    s.close();
    s = start({ keyWrapper: wrapper });
    await s.vault.ready();
    expect(await s.rowMac.load()).toBe('verified');
    expect(remaining()).toBe(0);
    expect(readState(t.db.conn).row_versions).toEqual(before.row_versions);
    expect(readState(t.db.conn).epoch).toBe(before.epoch);
    expect(s.rowMac.integrity.view()).toEqual({
      anchorUnconfirmed: null,
      resets: [],
      reviewPending: false,
    });
    expect(keyRows().find((k) => k.id === old)?.retired_at).not.toBeNull();
    expect(s.vault.keyFor(old) === undefined).toBe(true);
  });

  it('L03 AC 5: passphrase mode — a rekey killed after the first batch stays readable and the next unlock finishes it', async () => {
    t = migratedTestDb();
    seedBootFacts(t.db);
    let s = start({ fault: crashAfterFirstBatch() });
    await s.api.vaultSetup({ method: 'passphrase', passphrase: PASS }, P);
    const values = await fill(s);
    await expect(s.api.vaultRekey({ passphrase: PASS }, P)).rejects.toMatchObject({
      code: 'core.internal',
    });
    expect(keyIds()).toHaveLength(2); // a readable mix
    readAll(s, values);

    s.close();
    s = start();
    await s.vault.ready();
    await s.api.vaultUnlock({ passphrase: PASS }, P);
    expect(statuses()).toEqual(['ok']);
    const [oldKey, newKey] = keyRows();
    expect(keyIds()).toEqual([newKey?.id]);
    expect(oldKey).toMatchObject({ status: 'retired' });
    expect(oldKey?.retired_at).not.toBeNull();
    readAll(s, values);
  });

  it('L03 AC 5: safe-storage mode — the boot unlock resumes the rekey; nothing is marked unreadable', async () => {
    t = migratedTestDb();
    seedBootFacts(t.db);
    const wrapper: VaultKeyWrapper = testKeyWrapper();
    let s = start({ keyWrapper: wrapper, fault: crashAfterFirstBatch() });
    await s.vault.ready();
    const values = await fill(s);
    await expect(s.api.vaultRekey({}, P)).rejects.toMatchObject({ code: 'core.internal' });

    s.close();
    s = start({ keyWrapper: wrapper });
    await s.vault.ready();
    expect((await s.api.vaultStatus()).state).toBe('unlocked');
    expect(statuses()).toEqual(['ok']);
    expect(keyIds()).toHaveLength(1);
    readAll(s, values);
  });

  it('a row whose key this process does not hold fails vault.unreadable and is not marked', async () => {
    t = migratedTestDb();
    const s = start();
    await s.api.vaultSetup({ method: 'passphrase', passphrase: PASS }, P);
    const out = await s.api.setSecret({ kind: 'api-key', label: 'k', value: 'value-0123456' }, P);
    const id = out.value.ref.slice('secret://'.length);
    // A retired key whose wrap this process cannot open, still referenced by the row.
    t.db.write((tx) => {
      tx.conn
        .prepare(
          `insert into vault_keys (id, status, wrap_method, wrapped_key, check_value, created_at)
           values ('vk_unheld', 'retired', 'safe-storage', x'00', x'00', 0)`,
        )
        .run();
      tx.conn.prepare("update secrets set key_id = 'vk_unheld' where id = ?").run(id);
    });
    expect(() => s.store.resolve(out.value.ref)).toThrow(
      expect.objectContaining({ code: 'vault.unreadable' }),
    );
    const row = t.db.conn.prepare('select * from secrets where id = ?').get(id) as SecretRow;
    expect(row.status).toBe('ok');
  });
});
