import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { SecretRef } from '@koda/contracts/entities/vault';
import { migratedTestDb, type MigratedTestDb } from '../db/testing';
import { providersHarness } from './test-harness';

/**
 * L04 §7, L03 §5.4: keys stored before origin binding existed (`allowed_origins` NULL) are bound
 * to their connection's origin when the module starts; a bound key is never re-bound.
 */

const LOCAL = { principal: 'local-desktop' as const };
const KEY = 'sk-proj-BINDCANARY-0123456789abcd';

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

const secretOf = (credentialId: string): SecretRef => {
  const row = db.db.conn
    .prepare('select secret_id from provider_credentials where id = ?')
    .get(credentialId) as { secret_id: string };
  return `secret://${row.secret_id}`;
};

/** Stops the module and starts it again over the same database and vault. */
async function restart() {
  h.providers.stop();
  await h.providers.settled();
  h = providersHarness(db, { vault: h.vault });
  h.providers.start({ safeMode: false });
}

describe('binding legacy provider keys at start (L04 §7)', () => {
  it('binds an unbound key to the origin of its connection, brand default and custom alike', async () => {
    const f = h.providers.facade;
    const openai = f.list({}, LOCAL).find((p) => p.brand === 'openai');
    if (!openai) throw new Error('no openai row');
    const a = f.addCredential(
      { connectionId: openai.id, kind: 'api-key', label: 'A', secretFormId: h.vault.form(KEY) },
      LOCAL,
    ).value;
    const custom = f.addConnection(
      { kind: 'custom', name: 'Gateway', baseUrl: 'https://gw.example.com:8443/v1' },
      LOCAL,
    ).value;
    const b = f.addCredential(
      { connectionId: custom.id, kind: 'api-key', label: 'B', secretFormId: h.vault.form(KEY) },
      LOCAL,
    ).value;
    h.vault.unbind(secretOf(a.id));
    h.vault.unbind(secretOf(b.id));
    expect(h.vault.originsOf(secretOf(a.id))).toBeUndefined();

    await restart();

    expect(h.vault.originsOf(secretOf(a.id))).toEqual(['https://api.openai.com']);
    expect(h.vault.originsOf(secretOf(b.id))).toEqual(['https://gw.example.com:8443']);
  });

  it('leaves a bound key as it is', async () => {
    const f = h.providers.facade;
    const openai = f.list({}, LOCAL).find((p) => p.brand === 'openai');
    if (!openai) throw new Error('no openai row');
    const a = f.addCredential(
      { connectionId: openai.id, kind: 'api-key', label: 'A', secretFormId: h.vault.form(KEY) },
      LOCAL,
    ).value;
    const before = h.vault.originsOf(secretOf(a.id));
    await restart();
    expect(h.vault.originsOf(secretOf(a.id))).toEqual(before);
  });
});
