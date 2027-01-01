import { afterEach, describe, expect, it } from 'vitest';
import { migratedTestDb, type MigratedTestDb } from '../db/testing';
import type { Secrets } from './create-secrets';
import { secretsHarness } from './test-harness';

const P = 'local-desktop' as const;
const PASS = 'correct horse battery staple';

let t: MigratedTestDb | undefined;
let s: Secrets | undefined;
afterEach(() => {
  s?.close();
  t?.close();
});

describe('SecretInfo port (metadata only, offered to providers)', () => {
  it('reads the stored hint and health, and never a value', async () => {
    t = migratedTestDb();
    s = secretsHarness(t);
    await s.api.vaultSetup({ method: 'passphrase', passphrase: PASS }, P);
    const value = 'sk-proj-INFOPORT-0123456789ABCDEF';
    const out = await s.api.setSecret({ kind: 'api-key', label: 'Key', value }, P);
    const id = out.value.ref.slice('secret://'.length);

    expect(s.info.hint(id)).toBe('sk-proj-…CDEF');
    expect(s.info.health(id)).toBe('ok');
    expect(s.info.hint('sec_missing')).toBeNull();
    expect(s.info.health('sec_missing')).toBe('missing');

    t.db.conn.prepare("update secrets set status = 'unreadable' where id = ?").run(id);
    expect(s.info.health(id)).toBe('missing');
  });

  it('reads locked while the vault is not unlocked', async () => {
    t = migratedTestDb();
    const first = secretsHarness(t);
    await first.api.vaultSetup({ method: 'passphrase', passphrase: PASS }, P);
    const out = await first.api.setSecret(
      { kind: 'api-key', label: 'K', value: 'sk-x-LOCK1234' },
      P,
    );
    const id = out.value.ref.slice('secret://'.length);
    first.close();

    s = secretsHarness(t);
    expect(s.info.health(id)).toBe('locked');
    let unlocked = 0;
    s.info.onUnlocked(() => {
      unlocked += 1;
    });
    await s.api.vaultUnlock({ passphrase: PASS }, P);
    expect(unlocked).toBe(1);
    expect(s.info.health(id)).toBe('ok');
  });
});
