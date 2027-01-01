import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { ProviderBrand } from '@koda/contracts/entities/provider';
import type { SecretRef } from '@koda/contracts/entities/vault';
import { migratedTestDb, type MigratedTestDb } from '../db/testing';
import { KodaError } from '../kernel';
import { providersHarness } from './test-harness';

/**
 * L04 §7, L03 §5.4: a stored API key is bound in the vault to its connection's origin when it is
 * claimed, and a base-URL edit never carries it to another origin.
 */

const LOCAL = { principal: 'local-desktop' as const };
const KEY = 'sk-proj-ORIGINCANARY-0123456789abcd';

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
const credRow = (id: string) =>
  db.db.conn.prepare('select status, secret_id from provider_credentials where id = ?').get(id) as {
    status: string;
    secret_id: string | null;
  };
const ref = (secretId: string | null): SecretRef => `secret://${secretId ?? ''}`;

function codeOf(fn: () => unknown): string {
  try {
    fn();
  } catch (error) {
    if (error instanceof KodaError) return error.code;
    throw error;
  }
  throw new Error('expected a KodaError');
}

describe('key origin binding (L04 §7)', () => {
  it('binds the claimed key to the effective base URL origin in the claim transaction', async () => {
    const openai = seeded('openai');
    const cred = f().addCredential(
      { connectionId: openai.id, kind: 'api-key', label: 'Work', secretFormId: h.vault.form(KEY) },
      LOCAL,
    ).value;
    await h.providers.settled();
    expect(h.vault.originsOf(ref(credRow(cred.id).secret_id))).toEqual(['https://api.openai.com']);

    const custom = f().addConnection(
      { kind: 'custom', name: 'Gateway', baseUrl: 'https://gw.example.com:8443/v1' },
      LOCAL,
    ).value;
    const key = f().addCredential(
      { connectionId: custom.id, kind: 'api-key', label: 'Key', secretFormId: h.vault.form(KEY) },
      LOCAL,
    ).value;
    expect(h.vault.originsOf(ref(credRow(key.id).secret_id))).toEqual([
      'https://gw.example.com:8443',
    ]);
  });

  it('refuses a base URL on another origin while a key is stored; nothing changes', async () => {
    const openai = seeded('openai');
    const cred = f().addCredential(
      { connectionId: openai.id, kind: 'api-key', label: 'Work', secretFormId: h.vault.form(KEY) },
      LOCAL,
    ).value;
    await h.providers.settled();
    expect(credRow(cred.id).status).toBe('ok');
    for (const baseUrl of [
      'https://other.example/v1',
      'https://api.openai.com:8443/v1',
      'https://api.openai.com.evil.example/v1',
    ]) {
      expect(codeOf(() => f().updateConnection({ id: openai.id, baseUrl }, LOCAL))).toBe(
        'provider.key_origin_changed',
      );
    }
    expect(seeded('openai')).toMatchObject({ status: 'connected' });
    expect(credRow(cred.id).status).toBe('ok');
    expect(
      db.db.conn.prepare('select base_url from provider_connections where id = ?').get(openai.id),
    ).toEqual({ base_url: null });
  });

  it('a same-origin edit is allowed and leaves the credentials untested (L04 §4.1)', async () => {
    const openai = seeded('openai');
    const cred = f().addCredential(
      { connectionId: openai.id, kind: 'api-key', label: 'Work', secretFormId: h.vault.form(KEY) },
      LOCAL,
    ).value;
    await h.providers.settled();
    expect(seeded('openai').status).toBe('connected');
    f().updateConnection({ id: openai.id, baseUrl: 'https://api.openai.com/v2' }, LOCAL);
    expect(credRow(cred.id).status).toBe('untested');
    expect(seeded('openai').status).toBe('disconnected');
    // Renaming alone moves nothing.
    await f().test({ credentialId: cred.id }, LOCAL);
    f().updateConnection({ id: openai.id, name: 'OpenAI work' }, LOCAL);
    expect(credRow(cred.id).status).toBe('ok');
  });

  it('after the key is removed the address can move, and a new key binds to it', async () => {
    const conn = f().addConnection(
      { kind: 'custom', name: 'Gateway', baseUrl: 'https://gw.example.com/v1' },
      LOCAL,
    ).value;
    const key = f().addCredential(
      { connectionId: conn.id, kind: 'api-key', label: 'Key', secretFormId: h.vault.form(KEY) },
      LOCAL,
    ).value;
    expect(
      codeOf(() =>
        f().updateConnection({ id: conn.id, baseUrl: 'https://gw2.example.com' }, LOCAL),
      ),
    ).toBe('provider.key_origin_changed');
    f().removeCredential({ id: key.id }, LOCAL);
    f().updateConnection({ id: conn.id, baseUrl: 'https://gw2.example.com/v1' }, LOCAL);
    const again = f().addCredential(
      { connectionId: conn.id, kind: 'api-key', label: 'Key', secretFormId: h.vault.form(KEY) },
      LOCAL,
    ).value;
    expect(h.vault.originsOf(ref(credRow(again.id).secret_id))).toEqual([
      'https://gw2.example.com',
    ]);
    // A key-less credential has nothing to bind: the address may move, the test is stale.
    const open = f().addConnection(
      { kind: 'custom', name: 'Open', baseUrl: 'https://open.example.com/v1' },
      LOCAL,
    ).value;
    const none = f().addCredential(
      { connectionId: open.id, kind: 'none', label: 'Open' },
      LOCAL,
    ).value;
    await h.providers.settled();
    expect(credRow(none.id).status).toBe('ok');
    f().updateConnection({ id: open.id, baseUrl: 'https://elsewhere.example.com/v1' }, LOCAL);
    expect(credRow(none.id).status).toBe('untested');
  });
});
