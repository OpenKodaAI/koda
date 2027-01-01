import { Buffer } from 'node:buffer';
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { SECURE_FORM_TTL_MS, type SecureFormField } from '@koda/contracts/entities/vault';
import type { Principal } from '@koda/contracts/principal';
import { KodaError } from '../kernel';
import { migratedTestDb, seedToolRun, type MigratedTestDb } from '../db/testing';
import type { Secrets } from './create-secrets';
import { secretsHarness } from './test-harness';

const P = 'local-desktop' as const;
const DEVICE: Principal = 'device:dev_01JF0000000000000000000000';
const API_KEY = 'sk-or-v1-FORMVALUE-0123456789abcdef';
const ORG = 'org-form-value-9876543210';

const fields: SecureFormField[] = [
  { name: 'apiKey', label: 'API key', kind: 'secret', required: true, secretKind: 'api-key' },
  { name: 'org', label: 'Organisation', kind: 'text', required: false, secretKind: 'generic' },
];

let t: MigratedTestDb;
let s: Secrets;
beforeEach(async () => {
  t = migratedTestDb();
  s = secretsHarness(t);
  await s.api.vaultSetup({ method: 'passphrase', passphrase: 'correct horse battery' }, P);
});
afterEach(() => {
  s.close();
  t.close();
});

async function failure(call: Promise<unknown>): Promise<KodaError> {
  try {
    await call;
  } catch (error) {
    if (error instanceof KodaError) return error;
    throw error;
  }
  throw new Error('expected a KodaError');
}

async function createForm(formFields: SecureFormField[] = fields) {
  const out = await s.api.createForm(
    {
      purposeKey: 'providers.add.title',
      fields: formFields,
      target: { kind: 'provider-credential' },
    },
    P,
  );
  return out.value.requestId;
}

/** Every file of the data dir (database, WAL, backups) as bytes. */
function dataDirBytes(): Buffer[] {
  return readdirSync(t.dir).map((name) => readFileSync(join(t.dir, name)));
}

describe('Secure Form (L03 §4.2, §5.4)', () => {
  it('L03 AC 8: a submission stores the values as secrets and returns only refs; no table, backup or log holds them', async () => {
    const requestId = await createForm();
    const out = await s.api.submitForm({ requestId, values: { apiKey: API_KEY, org: ORG } }, P);
    const refs = out.value.refs;
    expect(Object.keys(refs).sort()).toEqual(['apiKey', 'org']);
    expect(JSON.stringify(out)).not.toContain(API_KEY);
    expect(s.store.resolve(refs.apiKey ?? '')).toBe(API_KEY);

    t.db.conn.pragma('wal_checkpoint(PASSIVE)');
    await t.db.conn.backup(join(t.dir, 'after-submit.bak'));
    for (const bytes of dataDirBytes()) {
      expect(bytes.includes(Buffer.from(API_KEY))).toBe(false);
      expect(bytes.includes(Buffer.from(ORG))).toBe(false);
    }
    const logs = JSON.stringify(t.sink.records);
    expect(logs).not.toContain(API_KEY);
    expect(logs).not.toContain(ORG);
  });

  it('L03 AC 9: of two concurrent submissions exactly one succeeds, the other gets secure_form.answered', async () => {
    const requestId = await createForm();
    const results = await Promise.allSettled([
      s.api.submitForm({ requestId, values: { apiKey: API_KEY } }, P),
      s.api.submitForm({ requestId, values: { apiKey: 'sk-or-v1-SECOND-attempt-value' } }, P),
    ]);
    expect(results.filter((r) => r.status === 'fulfilled')).toHaveLength(1);
    const rejected = results.find((r) => r.status === 'rejected');
    expect((rejected?.reason as KodaError).code).toBe('secure_form.answered');
    expect((t.db.conn.prepare('select count(*) as n from secrets').get() as { n: number }).n).toBe(
      1,
    );
  });

  it('L03 AC 9: a submission from a device principal fails rpc.forbidden', async () => {
    const requestId = await createForm();
    const error = await failure(s.api.submitForm({ requestId, value: API_KEY }, DEVICE));
    expect(error.code).toBe('rpc.forbidden');
  });

  it('refuses unknown or missing fields; `value` is the one-field shorthand', async () => {
    const requestId = await createForm();
    expect((await failure(s.api.submitForm({ requestId, value: API_KEY }, P))).code).toBe(
      'rpc.invalid_input',
    );
    expect((await failure(s.api.submitForm({ requestId, values: { org: ORG } }, P))).code).toBe(
      'rpc.invalid_input',
    );
    const single = await createForm([fields[0] as SecureFormField]);
    const out = await s.api.submitForm({ requestId: single, value: API_KEY }, P);
    expect(Object.keys(out.value.refs)).toEqual(['apiKey']);
  });

  it('expires after 30 minutes; unclaimed refs are deleted, claimed ones kept', async () => {
    const pending = await createForm();
    const unclaimed = await createForm();
    const claimed = await createForm();
    const a = await s.api.submitForm({ requestId: unclaimed, values: { apiKey: API_KEY } }, P);
    const b = await s.api.submitForm(
      { requestId: claimed, values: { apiKey: 'sk-claimed-12345678' } },
      P,
    );
    expect(s.store.peekForm(claimed)).toEqual(b.value.refs);
    t.db.write((tx) => s.store.claimForm(tx, claimed, { ownerKind: 'provider', ownerId: 'prv_1' }));
    expect((await failure(s.api.cancelForm({ requestId: claimed }, P))).code).toBe(
      'secure_form.answered',
    );

    t.clock.advance(30 * 60_000 + 60_000);
    expect((await failure(s.api.submitForm({ requestId: pending, value: API_KEY }, P))).code).toBe(
      'secure_form.expired',
    );
    const ids = (refs: Record<string, string>) => Object.values(refs).map((r) => r.slice(9));
    const exists = (id: string) =>
      t.db.conn.prepare('select 1 from secrets where id = ?').get(id) !== undefined;
    expect(ids(a.value.refs).every((id) => !exists(id))).toBe(true);
    expect(ids(b.value.refs).every(exists)).toBe(true);
    const owner = t.db.conn
      .prepare('select owner_kind, owner_id from secrets where id = ?')
      .get(ids(b.value.refs)[0]);
    expect(owner).toEqual({ owner_kind: 'provider', owner_id: 'prv_1' });
  });

  it('claim inside an owner transaction never opens a nested write, even when the form is due', async () => {
    const requestId = await createForm();
    await s.api.submitForm({ requestId, values: { apiKey: API_KEY } }, P);
    t.clock.set(t.clock.now() + 31 * 60_000); // due, but the sweep has not run
    let code: string | undefined;
    t.db.write((tx) => {
      try {
        s.store.claimForm(tx, requestId, { ownerKind: 'provider', ownerId: 'prv_1' });
      } catch (error) {
        code = (error as KodaError).code;
      }
    });
    expect(code).toBe('secure_form.expired');
  });

  it('a claim can bind the refs to their destination origin in the same transaction (§5.4)', async () => {
    const requestId = await createForm([fields[0] as SecureFormField]);
    const out = await s.api.submitForm({ requestId, value: API_KEY }, P);
    const ref = out.value.refs.apiKey ?? '';
    t.db.write((tx) =>
      s.store.claimForm(
        tx,
        requestId,
        { ownerKind: 'provider', ownerId: 'crd_1' },
        { allowedOrigins: ['https://api.vendor.test'] },
      ),
    );
    const row = t.db.conn
      .prepare('select owner_kind, owner_id, allowed_origins from secrets where id = ?')
      .get(ref.slice(9));
    expect(row).toEqual({
      owner_kind: 'provider',
      owner_id: 'crd_1',
      allowed_origins: '["https://api.vendor.test"]',
    });
    expect(s.store.resolve(ref, { targetOrigin: 'https://api.vendor.test' })).toBe(API_KEY);
    for (const other of ['https://other.example', 'http://api.vendor.test', undefined]) {
      const error = await failure(
        Promise.resolve().then(() =>
          s.store.resolve(ref, other === undefined ? {} : { targetOrigin: other }),
        ),
      );
      expect(error.code).toBe('secret.origin_mismatch');
    }
    // A malformed origin is refused and claims nothing.
    const bad = await createForm([fields[0] as SecureFormField]);
    await s.api.submitForm({ requestId: bad, value: API_KEY }, P);
    let code: string | undefined;
    t.db.write((tx) => {
      try {
        s.store.claimForm(
          tx,
          bad,
          { ownerKind: 'provider', ownerId: 'crd_2' },
          { allowedOrigins: ['not an origin'] },
        );
      } catch (error) {
        code = (error as KodaError).code;
      }
    });
    expect(code).toBe('rpc.invalid_input');
  });

  it("bindUnbound binds an owner's unbound refs once and never re-binds a bound one (§5.4)", async () => {
    const requestId = await createForm([fields[0] as SecureFormField]);
    const out = await s.api.submitForm({ requestId, value: API_KEY }, P);
    const ref = out.value.refs.apiKey ?? '';
    const owner = { ownerKind: 'provider' as const, ownerId: 'crd_9' };
    // Claimed without a destination: what keys saved before the binding look like.
    t.db.write((tx) => s.store.claimForm(tx, requestId, owner));
    expect(s.store.resolve(ref, { targetOrigin: 'https://anywhere.example' })).toBe(API_KEY);
    expect(t.db.write((tx) => s.store.bindUnbound(tx, owner, ['https://api.vendor.test']))).toBe(1);
    expect(s.store.resolve(ref, { targetOrigin: 'https://api.vendor.test' })).toBe(API_KEY);
    const error = await failure(
      Promise.resolve().then(() => s.store.resolve(ref, { targetOrigin: 'https://other.example' })),
    );
    expect(error.code).toBe('secret.origin_mismatch');
    expect(t.db.write((tx) => s.store.bindUnbound(tx, owner, ['https://other.example']))).toBe(0);
    expect(s.store.resolve(ref, { targetOrigin: 'https://api.vendor.test' })).toBe(API_KEY);
  });

  it('cancel answers a pending form; a second cancel fails secure_form.answered', async () => {
    const requestId = await createForm();
    await s.api.cancelForm({ requestId }, P);
    expect((await failure(s.api.cancelForm({ requestId }, P))).code).toBe('secure_form.answered');
    expect((await failure(s.api.submitForm({ requestId, value: API_KEY }, P))).code).toBe(
      'secure_form.answered',
    );
  });
});

describe('L03 AC 8, 9, 24: invocation-bound agent form', () => {
  function open(check: () => void = () => undefined) {
    const { agentId, runId } = seedToolRun(t);
    const conversationId = t.db.conn
      .prepare<[string], { id: string }>('select conversation_id id from runs where id=?')
      .get(runId)?.id;
    if (!conversationId) throw new Error('missing seeded conversation');
    const request = {
      agentId,
      runId,
      conversationId,
      name: 'Vercel',
      origin: 'https://api.vercel.com',
    };
    return t.db.write((tx) => s.agentForms.openOnce(tx, request, check));
  }

  it('delivers one local submission to its caller and never stores a reusable credential', async () => {
    expect(typeof s.agentForms.openOnce).toBe('function');
    const form = open();
    const signal = new AbortController().signal;
    const outcome = form.wait(signal);
    const input = { requestId: form.id, values: { value: API_KEY } };
    await expect(s.api.submitForm(input, DEVICE)).rejects.toMatchObject({ code: 'rpc.forbidden' });
    const [one, two] = await Promise.allSettled([
      s.api.submitForm(input, P),
      s.api.submitForm(input, P),
    ]);
    expect(one).toMatchObject({ status: 'fulfilled', value: { value: { ok: true, refs: {} } } });
    expect(two).toMatchObject({ status: 'rejected', reason: { code: 'secure_form.answered' } });
    const answer = await outcome;
    expect(answer.state === 'submitted' && answer.value === API_KEY).toBe(true);
    await expect(form.wait(signal)).rejects.toMatchObject({ code: 'secure_form.answered' });
    expect(await s.agentForms.wait(form.id, signal)).toEqual({ state: 'cancelled' });
    expect(t.db.conn.prepare('select count(*) from secrets').pluck().get()).toBe(0);
    expect(dataDirBytes().some((b) => b.includes(API_KEY))).toBe(false);
  });

  it('checks the same live requester even when the row or the grant changes', async () => {
    let valid = true;
    const form = open(() => {
      if (!valid) throw new KodaError('guardrail.denied');
    });
    const cancel = new AbortController();
    const outcome = form.wait(cancel.signal);
    const submit = () => s.api.submitForm({ requestId: form.id, value: API_KEY }, P);
    valid = false;
    await expect(submit()).rejects.toMatchObject({ code: 'guardrail.denied' });
    valid = true;
    t.db.write(({ conn }) =>
      conn.prepare("update secure_forms set agent_id='other' where id=?").run(form.id),
    );
    await expect(submit()).rejects.toMatchObject({ code: 'secure_form.not_found' });
    cancel.abort();
    expect(await outcome).toEqual({ state: 'cancelled' });
    await expect(submit()).rejects.toMatchObject({ code: 'secure_form.answered' });
    expect(t.db.conn.prepare('select count(*) from secrets').pluck().get()).toBe(0);
  });

  it('discards a rolled-back answer and observes cancellation during another commit', async () => {
    const form = open();
    const cancel = new AbortController();
    const outcome = form.wait(cancel.signal);
    t.db.setBeforeCommit(() => {
      throw new KodaError('core.internal');
    });
    try {
      await expect(
        s.api.submitForm({ requestId: form.id, value: API_KEY }, P),
      ).rejects.toMatchObject({ code: 'core.internal' });
    } finally {
      t.db.setBeforeCommit(undefined);
    }
    t.db.write(() => cancel.abort());
    expect(await outcome).toEqual({ state: 'cancelled' });
    expect(
      t.db.conn.prepare('select state from secure_forms where id=?').pluck().get(form.id),
    ).toBe('cancelled');
    expect(dataDirBytes().some((b) => b.includes(API_KEY))).toBe(false);
  });

  it('resists a lost in-memory claimant, expiry and reference substitution', async () => {
    const form = open();
    const outcome = form.wait(new AbortController().signal);
    await expect(
      s.api.submitForm({ requestId: form.id, value: 'secret://' + t.ids.next('sec') }, P),
    ).rejects.toMatchObject({ code: 'tool.secret_ref_not_accepted' });
    const another = secretsHarness(t, { noRowMac: true });
    try {
      await another.api.vaultUnlock({ passphrase: 'correct horse battery' }, P);
      await expect(
        another.api.submitForm({ requestId: form.id, value: API_KEY }, P),
      ).rejects.toMatchObject({ code: 'secure_form.not_found' });
    } finally {
      another.close();
    }
    t.clock.advance(SECURE_FORM_TTL_MS);
    expect(await outcome).toEqual({ state: 'expired' });
    expect(t.db.conn.prepare('select count(*) from secrets').pluck().get()).toBe(0);
  });
});
