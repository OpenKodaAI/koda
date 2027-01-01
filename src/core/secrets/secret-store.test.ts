import { Buffer } from 'node:buffer';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { KodaError } from '../kernel';
import { migratedTestDb, type MigratedTestDb } from '../db/testing';
import type { Secrets } from './create-secrets';
import { eventRows, secretsHarness } from './test-harness';

const P = 'local-desktop' as const;
const PASS = 'correct horse battery staple';

let t: MigratedTestDb;
let s: Secrets;
beforeEach(async () => {
  t = migratedTestDb();
  s = secretsHarness(t);
  await s.api.vaultSetup({ method: 'passphrase', passphrase: PASS }, P);
});
afterEach(() => {
  s.close();
  t.close();
});

function failure(fn: () => unknown): KodaError {
  try {
    fn();
  } catch (error) {
    if (error instanceof KodaError) return error;
    throw error;
  }
  throw new Error('expected a KodaError');
}

async function asyncFailure(call: Promise<unknown>): Promise<KodaError> {
  try {
    await call;
  } catch (error) {
    if (error instanceof KodaError) return error;
    throw error;
  }
  throw new Error('expected a KodaError');
}

async function add(value: string, extra: Record<string, unknown> = {}) {
  const out = await s.api.setSecret({ kind: 'api-key', label: 'Key', value, ...extra }, P);
  return out.value.ref;
}

const idOf = (ref: string) => ref.slice('secret://'.length);
const rowOf = (id: string) =>
  t.db.conn.prepare('select * from secrets where id = ?').get(id) as Record<string, unknown>;

describe('encryption at rest (L03 §5.1)', () => {
  it('L03 AC 2: a secret round-trips and its row holds no plaintext bytes of the value', async () => {
    const value = 'sk-ant-api03-ROUNDTRIP-0123456789abcdef';
    const ref = await add(value);
    expect(s.store.resolve(ref)).toBe(value);
    const row = rowOf(idOf(ref));
    for (const cell of Object.values(row)) {
      const bytes = Buffer.isBuffer(cell) ? cell : Buffer.from(String(cell));
      expect(bytes.includes(Buffer.from(value))).toBe(false);
      expect(bytes.includes(Buffer.from('ROUNDTRIP'))).toBe(false);
    }
    // The hint keeps a known prefix and the last four characters only (§5.3).
    expect(row.hint).toBe('sk-ant-…cdef');
  });

  it('L03 AC 3: swapping ciphertext and nonce of two rows makes both reads fail (AAD binding)', async () => {
    const a = await add('first-value-aaaaaaaaaa');
    const b = await add('second-value-bbbbbbbbb');
    const ra = rowOf(idOf(a));
    const rb = rowOf(idOf(b));
    const swap = t.db.conn.prepare('update secrets set nonce = ?, ciphertext = ? where id = ?');
    t.db.write(() => {
      swap.run(rb.nonce, rb.ciphertext, idOf(a));
      swap.run(ra.nonce, ra.ciphertext, idOf(b));
    });
    expect(failure(() => s.store.resolve(a)).code).toBe('vault.unreadable');
    expect(failure(() => s.store.resolve(b)).code).toBe('vault.unreadable');
  });

  it('L03 AC 52: a row whose AEAD fails under its key reads as status unreadable', async () => {
    const ref = await add('tampered-value-cccccccc');
    const row = rowOf(idOf(ref));
    const bad = Buffer.from(row.ciphertext as Buffer);
    bad[0] = (bad[0] ?? 0) ^ 0xff;
    t.db.write((tx) =>
      tx.conn.prepare('update secrets set ciphertext = ? where id = ?').run(bad, idOf(ref)),
    );
    const error = failure(() => s.store.resolve(ref));
    expect(error.code).toBe('vault.unreadable');
    const listed = await s.api.listSecrets({});
    expect(listed.items.find((m) => m.id === idOf(ref))?.status).toBe('unreadable');
    expect(eventRows(t.db).some((e) => e.name === 'secret.updated')).toBe(true);
  });
});

describe('secrets.set / list / delete (L03 §3)', () => {
  it('lists metadata only, never values', async () => {
    const value = 'listed-value-never-shown-123';
    await add(value);
    const listed = await s.api.listSecrets({});
    expect(listed.items).toHaveLength(1);
    expect(JSON.stringify(listed)).not.toContain(value);
  });

  it('replaces a value with expectedRev; a stale expectedRev fails db.conflict', async () => {
    const ref = await add('version-one-value-xx');
    const id = idOf(ref) as `sec_${string}`;
    await s.api.setSecret(
      { id, kind: 'api-key', label: 'Key', value: 'version-two-value-yy', expectedRev: 1 },
      P,
    );
    expect(s.store.resolve(ref)).toBe('version-two-value-yy');
    const stale = await asyncFailure(
      s.api.setSecret({ id, kind: 'api-key', label: 'Key', value: 'v3', expectedRev: 1 }, P),
    );
    expect(stale.code).toBe('db.conflict');
  });

  it('refuses a login without allowed origins, and a value over 64 KiB', async () => {
    const login = JSON.stringify({ username: 'ada', password: 'p4ssw0rd-long-enough' });
    expect(
      (await asyncFailure(s.api.setSecret({ kind: 'login', label: 'Site', value: login }, P))).code,
    ).toBe('rpc.invalid_input');
    const big = 'x'.repeat(65_537);
    expect((await asyncFailure(add(big))).code).toBe('secret.too_large');
  });

  it('deleting a secret held by a provider fails secret.in_use; an unowned one is deleted', async () => {
    const held = await add('held-by-provider-value', { ownerKind: 'provider', ownerId: 'prv_x' });
    const loose = await add('unowned-value-to-delete');
    const inUse = await asyncFailure(s.api.deleteSecret({ id: idOf(held) as `sec_${string}` }, P));
    expect(inUse.code).toBe('secret.in_use');
    await s.api.deleteSecret({ id: idOf(loose) as `sec_${string}` }, P);
    expect(rowOf(idOf(loose))).toBeUndefined();
    t.db.write((tx) => s.store.deleteOwned(tx, 'provider', 'prv_x', 'system'));
    expect(rowOf(idOf(held))).toBeUndefined();
  });

  it('resolve refuses a login outside its allowed origins and writes an audit event', async () => {
    const login = JSON.stringify({ username: 'ada', password: 'p4ssw0rd-long-enough' });
    const out = await s.api.setSecret(
      { kind: 'login', label: 'Site', value: login, allowedOrigins: ['https://example.com'] },
      P,
    );
    expect(s.store.resolve(out.value.ref, { targetOrigin: 'https://example.com' })).toBe(login);
    const error = failure(() =>
      s.store.resolve(out.value.ref, { targetOrigin: 'https://evil.example.net' }),
    );
    expect(error.code).toBe('secret.origin_mismatch');
    const event = eventRows(t.db).find((e) => e.name === 'secret.origin_mismatch');
    expect(event?.audit).toBe(1);
    expect(event?.payload).not.toContain('p4ssw0rd');
  });

  it('resolve refuses a ref requested by another agent with secret.wrong_agent (§5.4)', async () => {
    const ref = await add('requested-by-one-agent');
    t.db.conn
      .prepare('update secrets set requested_by_agent = ? where id = ?')
      .run('agt_owner', idOf(ref));
    expect(s.store.resolve(ref, { agentId: 'agt_owner' })).toBe('requested-by-one-agent');
    expect(failure(() => s.store.resolve(ref, { agentId: 'agt_other' })).code).toBe(
      'secret.wrong_agent',
    );
    expect(failure(() => s.store.resolve(ref)).code).toBe('secret.wrong_agent');
  });

  it('resolve inside an owner transaction joins it instead of nesting a write', async () => {
    const ref = await add('used-inside-a-tx-value');
    const value = t.db.write(() => s.store.resolve(ref));
    expect(value).toBe('used-inside-a-tx-value');
    expect(rowOf(idOf(ref)).last_used_at).toBe(t.clock.now());
  });

  it('an origin mismatch inside an owner transaction that rolls back keeps its audit event', async () => {
    const login = JSON.stringify({ username: 'ada', password: 'p4ssw0rd-long-enough' });
    const out = await s.api.setSecret(
      { kind: 'login', label: 'Site', value: login, allowedOrigins: ['https://example.com'] },
      P,
    );
    const error = failure(() =>
      t.db.write(() => s.store.resolve(out.value.ref, { targetOrigin: 'https://evil.example' })),
    );
    expect(error.code).toBe('secret.origin_mismatch');
    const event = eventRows(t.db).find((e) => e.name === 'secret.origin_mismatch');
    expect(event?.audit).toBe(1);
  });

  it('an AEAD failure inside an owner transaction fails vault.unreadable and still marks the row', async () => {
    const ref = await add('tampered-inside-a-tx-value');
    const bad = Buffer.from(rowOf(idOf(ref)).ciphertext as Buffer);
    bad[0] = (bad[0] ?? 0) ^ 0xff;
    t.db.write((tx) =>
      tx.conn.prepare('update secrets set ciphertext = ? where id = ?').run(bad, idOf(ref)),
    );
    const error = failure(() => t.db.write(() => s.store.resolve(ref)));
    expect(error.code).toBe('vault.unreadable');
    expect(rowOf(idOf(ref)).status).toBe('unreadable');
  });
});
