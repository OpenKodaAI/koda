import { readdirSync } from 'node:fs';
import { afterEach, describe, expect, it } from 'vitest';
import { KodaError } from '../kernel';
import { migratedTestDb, type MigratedTestDb } from '../db/testing';
import { secretsHarness } from './test-harness';
import { parseVaultArgs, runVaultCommand } from './vault-cli';

let t: MigratedTestDb | undefined;
afterEach(() => {
  t?.close();
  t = undefined;
});

function codeOf(fn: () => unknown): string {
  try {
    fn();
  } catch (error) {
    if (error instanceof KodaError) return error.code;
    throw error;
  }
  return 'ok';
}

describe('koda-core vault (L01 §5.13, L03 §5.1)', () => {
  it('L03 AC 28: vault init --key-file is refused as an unknown option', () => {
    expect(codeOf(() => parseVaultArgs(['vault', 'init', '--key-file', '/k']))).toBe(
      'core.invalid_config',
    );
    expect(codeOf(() => parseVaultArgs(['vault', 'export']))).toBe('core.invalid_config');
    expect(parseVaultArgs(['vault', 'init'])).toBe('init');
  });

  it('L03 AC 28: vault init creates a passphrase-wrapped key and no vault.key file', async () => {
    const db = migratedTestDb();
    t = db;
    const s = secretsHarness(db);
    await runVaultCommand('init', s.vault, {
      readPassphrase: () => Promise.resolve('correct horse battery staple'),
    });
    const status = await s.vault.status();
    expect(status).toMatchObject({ state: 'unlocked', method: 'passphrase' });
    expect(readdirSync(db.dir).some((name) => name.includes('vault.key'))).toBe(false);

    await runVaultCommand('change-passphrase', s.vault, {
      readPassphrase: (purpose) =>
        Promise.resolve(
          purpose === 'current' ? 'correct horse battery staple' : 'a brand new phrase',
        ),
    });
    s.close();
    const again = secretsHarness(db);
    await again.vault.unlock({ passphrase: 'a brand new phrase' }, 'system');
    expect(again.vault.state()).toBe('unlocked');
    again.close();
  });
});
