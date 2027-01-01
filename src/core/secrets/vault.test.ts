import { seedBootFacts } from './row-mac/test-harness';
import { afterEach, describe, expect, it } from 'vitest';
import { KodaError } from '../kernel';
import { fakeHostBridge, testKeyWrapper } from '../api/testing';
import { migratedTestDb, type MigratedTestDb } from '../db/testing';
import type { Secrets } from './create-secrets';
import { DEFAULT_SCRYPT_COST } from './crypto';
import type { VaultKeyWrapper } from './ports';
import { eventRows, secretsHarness, type HarnessOptions } from './test-harness';

const P = 'local-desktop' as const;
const PASS = 'correct horse battery staple';
const OTHER = 'another long passphrase';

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

/** Closes `s` and boots the module again on the same database (a Core restart). */
function restart(s: Secrets, options: HarnessOptions = {}): Secrets {
  s.close();
  return start(options);
}

async function failure(call: Promise<unknown>): Promise<KodaError> {
  try {
    await call;
  } catch (error) {
    if (error instanceof KodaError) return error;
    throw error;
  }
  throw new Error('expected a KodaError');
}

const insecure = () => testKeyWrapper({ backend: 'basic_text', asyncAvailable: true });

/** A keychain that can be switched to refuse (another build) and back. */
function switchableWrapper(): VaultKeyWrapper & { foreign: boolean } {
  const inner = testKeyWrapper();
  const w = {
    foreign: false,
    backend: () => inner.backend(),
    wrap: (key: string) => inner.wrap(key),
    unwrap: (wrapped: string) =>
      w.foreign ? Promise.reject(new KodaError('vault.unreadable')) : inner.unwrap(wrapped),
  };
  return w;
}

const confirmBridge = (answer: boolean) =>
  fakeHostBridge({ 'os.confirm': () => ({ confirmed: answer }) });

const count = (table: string) =>
  (t.db.conn.prepare(`select count(*) as n from ${table}`).get() as { n: number }).n;

async function addSecret(s: Secrets, value = 'sk-test-0123456789abcdef') {
  const out = await s.api.setSecret({ kind: 'api-key', label: 'Test key', value }, P);
  return out.value.ref.slice('secret://'.length) as `sec_${string}`;
}

describe('vault boot and setup (L03 §4.1)', () => {
  it('L03 AC 1, L28 AC 17: with a basic_text safeStorage, creating a secret fails vault.unavailable and writes nothing', async () => {
    t = migratedTestDb();
    const s = start({ keyWrapper: insecure() });
    await s.vault.ready();
    expect((await s.api.vaultStatus()).state).toBe('unavailable');
    const error = await failure(s.api.setSecret({ kind: 'api-key', label: 'k', value: 'v' }, P));
    expect(error.code).toBe('vault.unavailable');
    expect(count('secrets')).toBe(0);
    expect(count('vault_keys')).toBe(0);
  });

  it('L03 AC 47: a fresh desktop database with a secure backend reaches unlocked at boot; setup safe-storage afterwards is a no-op', async () => {
    t = migratedTestDb();
    const s = start({ keyWrapper: testKeyWrapper() });
    const status = await s.api.vaultStatus();
    expect(status).toMatchObject({ state: 'unlocked', method: 'safe-storage', recoverySet: false });
    const before = t.db.conn.prepare('select * from vault_keys').all();
    await s.api.vaultSetup({ method: 'safe-storage' }, P);
    expect(t.db.conn.prepare('select * from vault_keys').all()).toEqual(before);
  });

  it('L03 AC 52: vault.setup from locked and vault.reset from unlocked fail vault.invalid_state', async () => {
    t = migratedTestDb();
    let s = start();
    await s.api.vaultSetup({ method: 'passphrase', passphrase: PASS }, P);
    expect((await failure(s.api.vaultReset({ confirm: 'RESET' }, P))).code).toBe(
      'vault.invalid_state',
    );
    s = restart(s);
    expect((await s.api.vaultStatus()).state).toBe('locked');
    expect(
      (await failure(s.api.vaultSetup({ method: 'passphrase', passphrase: OTHER }, P))).code,
    ).toBe('vault.invalid_state');
  });

  it('L03 AC 52: setup with a passphrase from unlocked re-wraps the same key; the new passphrase unlocks after restart', async () => {
    t = migratedTestDb();
    let s = start();
    await s.api.vaultSetup({ method: 'passphrase', passphrase: PASS }, P);
    const id = await addSecret(s, 'value-before-rewrap-123');
    const created = (await s.api.vaultStatus()).keyCreatedAt;
    t.clock.advance(5_000);
    await s.api.vaultSetup({ method: 'passphrase', passphrase: OTHER }, P);
    expect((await s.api.vaultStatus()).keyCreatedAt).toBe(created);
    s = restart(s);
    expect((await failure(s.api.vaultUnlock({ passphrase: PASS }, P))).code).toBe(
      'vault.wrong_passphrase',
    );
    await s.api.vaultUnlock({ passphrase: OTHER }, P);
    expect(s.store.resolve(`secret://${id}`)).toBe('value-before-rewrap-123');
  });

  it('refuses a passphrase under 12 characters with vault.weak_passphrase', async () => {
    t = migratedTestDb();
    const s = start();
    const error = await failure(s.api.vaultSetup({ method: 'passphrase', passphrase: 'short' }, P));
    expect(error.code).toBe('vault.weak_passphrase');
    expect(count('vault_keys')).toBe(0);
  });

  it('headless without vault init: secret writes fail vault.unavailable', async () => {
    t = migratedTestDb();
    const s = start();
    expect((await s.api.vaultStatus()).state).toBe('uninitialized');
    const error = await failure(s.api.setSecret({ kind: 'env', label: 'x', value: 'y' }, P));
    expect(error.code).toBe('vault.unavailable');
  });
});

describe('unreadable keychain, recovery and reset (L03 §4.1, §5.2)', () => {
  it('L03 AC 4: a foreign keychain gives unreadable; retryKeychain, recovery and reset each recover', async () => {
    t = migratedTestDb();
    const wrapper = switchableWrapper();
    let s = start({ keyWrapper: wrapper });
    await s.vault.ready();
    const id = await addSecret(s, 'sk-value-that-survives-1');
    await s.api.vaultSetRecoveryPassphrase({ passphrase: OTHER }, P);
    expect((await s.api.vaultStatus()).recoverySet).toBe(true);

    wrapper.foreign = true;
    s = restart(s, { keyWrapper: wrapper });
    expect((await s.api.vaultStatus()).state).toBe('unreadable');
    expect((await failure(s.api.vaultUnlock({ retryKeychain: true }, P))).code).toBe(
      'vault.unreadable',
    );
    wrapper.foreign = false;
    await s.api.vaultUnlock({ retryKeychain: true }, P);
    expect((await s.api.vaultStatus()).state).toBe('unlocked');

    wrapper.foreign = true;
    s = restart(s, { keyWrapper: wrapper });
    expect((await s.api.vaultStatus()).state).toBe('unreadable');
    await s.api.vaultUnlock({ recoveryPassphrase: OTHER }, P);
    expect(s.store.resolve(`secret://${id}`)).toBe('sk-value-that-survives-1');

    // Recovery re-wrapped the key for this keychain; a keychain that cannot unwrap it again.
    s = restart(s, { keyWrapper: insecureUnwrapSecureBackend(), bridge: confirmBridge(true) });
    expect((await s.api.vaultStatus()).state).toBe('unreadable');
    const reset = await s.api.vaultReset({ confirm: 'RESET' }, P);
    expect(reset.value.orphaned).toBe(1);
    const row = t.db.conn.prepare('select status from secrets where id = ?').get(id) as {
      status: string;
    };
    expect(row.status).toBe('orphaned');
  });

  it('L03 AC 22: from locked (passphrase), reset with confirm yes reaches unlocked with every secret orphaned', async () => {
    t = migratedTestDb();
    let s = start({ keyWrapper: testKeyWrapper() });
    await s.vault.ready();
    await s.api.vaultSetup({ method: 'passphrase', passphrase: PASS }, P);
    await addSecret(s);
    await addSecret(s, 'second-secret-value-xyz');
    s = restart(s, { keyWrapper: testKeyWrapper(), bridge: confirmBridge(true) });
    expect((await s.api.vaultStatus()).state).toBe('locked');
    const out = await s.api.vaultReset({ confirm: 'RESET' }, P);
    expect(out.value.orphaned).toBe(2);
    expect((await s.api.vaultStatus()).state).toBe('unlocked');
    const rows = t.db.conn
      .prepare('select status, length(ciphertext) as n, key_id from secrets')
      .all() as { status: string; n: number; key_id: string }[];
    const active = t.db.conn.prepare("select id from vault_keys where status = 'active'").get() as {
      id: string;
    };
    // AC 52: orphaned rows keep a zero-length ciphertext and the new key_id.
    for (const row of rows) expect(row).toEqual({ status: 'orphaned', n: 0, key_id: active.id });
    expect(count('vault_keys')).toBe(1);
    expect(eventRows(t.db).some((e) => e.name === 'vault.reset' && e.audit === 1)).toBe(true);
  });

  it('L03 AC 22: with confirm no, reset fails rpc.cancelled and nothing changes', async () => {
    t = migratedTestDb();
    let s = start({ keyWrapper: testKeyWrapper() });
    await s.vault.ready();
    await s.api.vaultSetup({ method: 'passphrase', passphrase: PASS }, P);
    await addSecret(s);
    s = restart(s, { keyWrapper: testKeyWrapper(), bridge: confirmBridge(false) });
    await s.vault.ready();
    const before = t.db.conn.prepare('select * from secrets').all();
    expect((await failure(s.api.vaultReset({ confirm: 'RESET' }, P))).code).toBe('rpc.cancelled');
    expect(t.db.conn.prepare('select * from secrets').all()).toEqual(before);
    expect((await s.api.vaultStatus()).state).toBe('locked');
  });
});

/** Unwraps nothing it did not wrap in this process, but reports a secure backend. */
function insecureUnwrapSecureBackend(): VaultKeyWrapper {
  return { ...testKeyWrapper(), unwrap: () => Promise.reject(new KodaError('vault.unreadable')) };
}

describe('unlock rate limit (L03 §5.1)', () => {
  it('L03 AC 52: after five failed unlocks and a restart, the sixth attempt is still delayed', async () => {
    t = migratedTestDb();
    let s = start();
    await s.api.vaultSetup({ method: 'passphrase', passphrase: PASS }, P);
    s = restart(s);
    await s.vault.ready();
    for (let i = 0; i < 5; i++) {
      expect((await failure(s.api.vaultUnlock({ passphrase: OTHER }, P))).code).toBe(
        'vault.wrong_passphrase',
      );
    }
    s = restart(s);
    const limited = await failure(s.api.vaultUnlock({ passphrase: PASS }, P));
    expect(limited.code).toBe('rpc.rate_limited');
    expect(limited.messageRef.params).toEqual({ retryAfterMs: 30_000 });
    t.clock.advance(30_000);
    await s.api.vaultUnlock({ passphrase: PASS }, P);
    expect((await s.api.vaultStatus()).state).toBe('unlocked');
  });
});

describe('rekey (L03 §5.2)', () => {
  it('re-encrypts every secret under a new key; without the passphrase in passphrase mode it fails rpc.invalid_input', async () => {
    t = migratedTestDb();
    seedBootFacts(t.db);
    let s = start();
    await s.api.vaultSetup({ method: 'passphrase', passphrase: PASS }, P);
    const id = await addSecret(s, 'rekeyed-value-0123456');
    expect((await failure(s.api.vaultRekey({}, P))).code).toBe('rpc.invalid_input');
    expect((await failure(s.api.vaultRekey({ passphrase: OTHER }, P))).code).toBe(
      'vault.wrong_passphrase',
    );
    const out = await s.api.vaultRekey({ passphrase: PASS }, P);
    expect(out.value.rewrapped).toBe(1);
    s = restart(s);
    await s.api.vaultUnlock({ passphrase: PASS }, P);
    expect(s.store.resolve(`secret://${id}`)).toBe('rekeyed-value-0123456');
    const keys = t.db.conn.prepare('select status from vault_keys order by status').all();
    expect(keys).toEqual([{ status: 'active' }, { status: 'retired' }]);
  });
});

describe('scrypt cost (L03 §5.1)', () => {
  it('L03 AC 23: setup and unlock succeed with N = 2^17 and maxmem 256 MiB off the main thread', async () => {
    t = migratedTestDb();
    let s = start({ scryptCost: DEFAULT_SCRYPT_COST });
    await s.api.vaultSetup({ method: 'passphrase', passphrase: PASS }, P);
    const kdf = JSON.parse(
      (t.db.conn.prepare('select kdf_params from vault_keys').get() as { kdf_params: string })
        .kdf_params,
    ) as { N: number };
    expect(kdf.N).toBe(2 ** 17);
    s = restart(s, { scryptCost: DEFAULT_SCRYPT_COST });
    await s.api.vaultUnlock({ passphrase: PASS }, P);
    expect((await s.api.vaultStatus()).state).toBe('unlocked');
  }, 60_000);
});

describe('topics (L03 §3)', () => {
  it('L03 AC 58: vault.unlock publishes vault and, with a provider secret, providers', async () => {
    t = migratedTestDb();
    let s = start();
    await s.api.vaultSetup({ method: 'passphrase', passphrase: PASS }, P);
    await s.api.setSecret(
      {
        kind: 'api-key',
        label: 'OpenAI',
        value: 'sk-provider-value-1234',
        ownerKind: 'provider',
        ownerId: 'prv_1',
      },
      P,
    );
    s = restart(s);
    await s.vault.ready();
    const head = t.feed.head();
    await s.api.vaultUnlock({ passphrase: PASS }, P);
    const topics = (
      t.db.conn.prepare('select topic from change_feed where change_seq > ?').all(head) as {
        topic: string;
      }[]
    ).map((r) => r.topic);
    expect(topics).toContain('vault');
    expect(topics).toContain('providers');
  });
});
