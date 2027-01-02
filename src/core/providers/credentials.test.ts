import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { PROVIDER_LIMITS, type ProviderBrand } from '@koda/contracts/entities/provider';
import { migratedTestDb, type MigratedTestDb } from '../db/testing';
import { KodaError } from '../kernel';
import { runtimePlan, writePlan } from './plans';
import { insertAgent, providersHarness } from './test-harness';

const LOCAL = { principal: 'local-desktop' as const };
const KEY = 'sk-ant-api03-CANARY-0123456789abcdef';

let db: MigratedTestDb;
let h: ReturnType<typeof providersHarness>;

beforeEach(() => {
  db = migratedTestDb();
  h = providersHarness(db);
  h.providers.start({ safeMode: false });
});
afterEach(async () => {
  h.providers.stop();
  await h.providers.settled();
  db.close();
});

const f = () => h.providers.facade;
const seeded = (brand: ProviderBrand) => {
  const row = f()
    .list({}, LOCAL)
    .find((p) => p.brand === brand);
  if (!row) throw new Error(`no ${brand} row`);
  return row;
};

function codeOf(fn: () => unknown): string {
  try {
    fn();
  } catch (error) {
    if (error instanceof KodaError) return error.code;
    throw error;
  }
  throw new Error('expected a KodaError');
}

function addKey(connectionId: string, label: string, value = KEY) {
  return f().addCredential(
    { connectionId, kind: 'api-key', label, secretFormId: h.vault.form(value) },
    LOCAL,
  );
}

/** A `cli` credential as L05 (M6) will write it: the M2 commands refuse the kind. */
function insertCli(connectionId: string, id = 'crd_01JF0000000000000000000C01'): string {
  db.db.write((tx) => {
    tx.conn
      .prepare(
        `insert into provider_credentials (id, connection_id, kind, label, runtime, created_at,
           updated_at) values (?, ?, 'cli', 'Subscription', 'claude-cli', 0, 0)`,
      )
      .run(id, connectionId);
  });
  return id;
}

describe('addCredential (L04 §3, §5.2)', () => {
  it('L04 AC 1: the key is claimed into the vault; views carry only the mask', async () => {
    const conn = seeded('anthropic');
    const out = addKey(conn.id, 'Work');
    const row = db.db.conn
      .prepare('select secret_id, masked from provider_credentials where id = ?')
      .get(out.value.id) as { secret_id: string; masked: string };
    expect(row.secret_id).toMatch(/^sec_/);
    expect(h.vault.owners.get(row.secret_id)).toBe(`provider:${out.value.id}`);
    expect(out.value.masked).toBe('sk-…cdef');
    await h.providers.settled();
    const view = seeded('anthropic');
    expect(view.maskedKey).toBe('sk-…cdef');
    expect(JSON.stringify([out, f().list({}, LOCAL)])).not.toContain(KEY);
    const dump = ['provider_connections', 'provider_credentials', 'events', 'change_feed']
      .map((t) => JSON.stringify(db.db.conn.prepare(`select * from ${t}`).all()))
      .join();
    expect(dump).not.toContain(KEY);
  });

  it('L04 AC 1: the first credential becomes the default, the second does not', () => {
    const conn = seeded('openai');
    const a = addKey(conn.id, 'A');
    const b = addKey(conn.id, 'B');
    expect(a.value.isDefault).toBe(true);
    expect(b.value.isDefault).toBe(false);
    expect(codeOf(() => addKey(conn.id, 'a'))).toBe('provider.label_taken');
  });

  it('L04 AC 25: kind cli is refused with provider.subscription_unsupported without the CLI runtimes', () => {
    for (const brand of ['deepseek', 'google', 'anthropic'] as const) {
      const conn = seeded(brand);
      expect(
        codeOf(() =>
          f().addCredential({ connectionId: conn.id, kind: 'cli', label: 'Sub' }, LOCAL),
        ),
      ).toBe('provider.subscription_unsupported');
    }
    expect(db.db.conn.prepare('select count(*) from provider_credentials').pluck().get()).toBe(0);
  });

  it('caps credentials per connection at 8', () => {
    const conn = seeded('openai');
    for (let i = 0; i < PROVIDER_LIMITS.credentialsPerConnection; i++) addKey(conn.id, `K${i}`);
    expect(codeOf(() => addKey(conn.id, 'one more'))).toBe('provider.limit_reached');
  });

  it('an unknown Secure Form changes nothing', () => {
    const conn = seeded('openai');
    expect(
      codeOf(() =>
        f().addCredential(
          { connectionId: conn.id, kind: 'api-key', label: 'X', secretFormId: 'sfm_missing' },
          LOCAL,
        ),
      ),
    ).toBe('secure_form.not_found');
    expect(db.db.conn.prepare('select count(*) from provider_credentials').pluck().get()).toBe(0);
  });
});

describe('removeCredential (L04 §5.2)', () => {
  it('L04 AC 40: a pinned credential is in_use until force, which unpins the agent', () => {
    const conn = seeded('anthropic');
    const cred = addKey(conn.id, 'Work').value;
    insertAgent(db.db, {
      id: 'agt_01JF0000000000000000000001',
      name: 'Ada',
      credentialId: cred.id,
    });
    let error: KodaError | undefined;
    try {
      f().removeCredential({ id: cred.id }, LOCAL);
    } catch (e) {
      error = e as KodaError;
    }
    expect(error?.code).toBe('provider.in_use');
    expect(error?.messageRef.params).toMatchObject({ count: 1, agents: 'Ada' });
    expect(h.vault.owners.size).toBe(1);

    const out = f().removeCredential({ id: cred.id, force: true }, LOCAL);
    expect(out.value.unpinnedAgents).toEqual(['agt_01JF0000000000000000000001']);
    expect(db.db.conn.prepare('select credential_id from agents').pluck().get()).toBeNull();
    expect(h.vault.owners.size).toBe(0);
  });

  it('L04 AC 40: removing the default promotes none and the connection asks for a default', () => {
    const conn = seeded('anthropic');
    const a = addKey(conn.id, 'A').value;
    const b = addKey(conn.id, 'B').value;
    f().removeCredential({ id: a.id }, LOCAL);
    const view = seeded('anthropic');
    expect(
      db.db.conn
        .prepare('select default_credential_id from provider_connections where id = ?')
        .pluck()
        .get(conn.id),
    ).toBeNull();
    expect(view.status).toBe('error');
    expect(view.credentials.map((c) => c.id)).toEqual([b.id]);
    expect(view.credentials[0]?.isDefault).toBe(false);
    expect(h.providers.selection.selectCredential(conn.id, { credentialId: null })).toBeNull();
    f().setDefaultCredential({ connectionId: conn.id, credentialId: b.id }, LOCAL);
    expect(h.providers.selection.selectCredential(conn.id, { credentialId: null })?.id).toBe(b.id);
  });
});

describe('plans (L04 §2.8)', () => {
  const periods = () =>
    db.db.conn
      .prepare('select plan_name, monthly_micro, valid_to from plan_periods order by id')
      .all() as {
      plan_name: string | null;
      monthly_micro: number | null;
      valid_to: number | null;
    }[];

  it('L04 AC 29: saving opens a period, a new price rolls it, removal closes it', () => {
    const conn = seeded('anthropic');
    const id = insertCli(conn.id);
    // Choosing a bundled plan and cancelling the dialog calls nothing: no price, no period.
    expect(periods()).toEqual([]);
    f().updateCredential({ id, plan: { key: 'max-5x', name: 'Max 5x', monthlyUsd: 100 } }, LOCAL);
    expect(periods()).toEqual([
      { plan_name: 'Max 5x', monthly_micro: 100_000_000, valid_to: null },
    ]);
    db.clock.advance(1000);
    f().updateCredential({ id, plan: { key: 'max-5x', name: 'Max 5x', monthlyUsd: 120 } }, LOCAL);
    const rolled = periods();
    expect(rolled).toHaveLength(2);
    expect(rolled[0]?.valid_to).not.toBeNull();
    expect(rolled[1]).toMatchObject({ monthly_micro: 120_000_000, valid_to: null });
    f().removeCredential({ id }, LOCAL);
    expect(periods().every((p) => p.valid_to !== null)).toBe(true);
    expect(periods()).toHaveLength(2);
  });

  it('L04 AC 29: a runtime-reported plan name leaves the price null', () => {
    const conn = seeded('anthropic');
    const id = insertCli(conn.id);
    const row = h.providers.directory.credentials(conn.id)[0];
    expect(row?.id).toBe(id);
    db.db.write((tx) => {
      const cred = tx.conn.prepare('select * from provider_credentials where id = ?').get(id);
      writePlan(tx, cred as never, runtimePlan(cred as never, 'Pro'), 1);
    });
    expect(
      db.db.conn
        .prepare('select plan_name, plan_monthly_micro from provider_credentials where id = ?')
        .get(id),
    ).toEqual({ plan_name: 'Pro', plan_monthly_micro: null });
  });

  it('a plan on an api-key credential or a price out of range is refused', () => {
    const conn = seeded('anthropic');
    const key = addKey(conn.id, 'K').value;
    expect(codeOf(() => f().updateCredential({ id: key.id, plan: { name: 'X' } }, LOCAL))).toBe(
      'provider.plan_invalid',
    );
    const cli = insertCli(conn.id);
    expect(
      codeOf(() =>
        f().updateCredential({ id: cli, plan: { name: 'X', monthlyUsd: 10_001 } }, LOCAL),
      ),
    ).toBe('provider.plan_invalid');
  });
});
