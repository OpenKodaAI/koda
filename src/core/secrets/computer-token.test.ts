import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { migratedTestDb, type MigratedTestDb } from '../db/testing';
import type { Secrets } from './create-secrets';
import { eventRows, secretsHarness } from './test-harness';

const P = 'local-desktop' as const;
const OWNER = 'wayland-portal';

let t: MigratedTestDb;
let s: Secrets;
beforeEach(() => {
  t = migratedTestDb();
  s = secretsHarness(t, {
    bridge: { call: async () => ({ confirmed: true }) as never },
  });
});
afterEach(() => {
  s.close();
  t.close();
});
const setup = () => s.api.vaultSetup({ method: 'passphrase', passphrase: 'correct horse' }, P);
const listed = async () => (await s.api.listSecrets({})).items;

describe('the token that Koda keeps for this computer', () => {
  it('L03 AC 34: it is listed as not revealable, cannot be revealed, and its owner removes it', async () => {
    await setup();
    const ref = s.store.setComputerToken(OWNER, 'portal-token-one');
    const [item] = await listed();
    expect(item).toMatchObject({
      kind: 'token',
      revealable: false,
      hint: null,
      ownerKind: 'computer',
      ownerId: OWNER,
    });
    const id = ref.slice('secret://'.length) as `sec_${string}`;
    for (const show of [s.api.revealSecret, s.api.copySecret])
      await expect(show({ id }, P)).rejects.toMatchObject({ code: 'secret.not_revealable' });
    expect(t.db.write((tx) => s.store.deleteOwned(tx, 'computer', OWNER, 'system'))).toBe(1);
    expect(await listed()).toEqual([]);
    expect(s.store.computerToken(OWNER)).toBeUndefined();
  });

  it('puts the next one in the place of the one before, and no event holds a value', async () => {
    await setup();
    const first = s.store.setComputerToken(OWNER, 'portal-token-one');
    expect(s.store.setComputerToken(OWNER, 'portal-token-two')).toBe(first);
    expect(await listed()).toHaveLength(1);
    expect(s.store.resolve(first)).toBe('portal-token-two');
    expect(JSON.stringify(eventRows(t.db))).not.toContain('portal-token');
  });

  it('writes nothing without an open vault', () => {
    expect(() => s.store.setComputerToken(OWNER, 'portal-token-one')).toThrow('vault.');
    expect(s.store.computerToken(OWNER)).toBeUndefined();
  });
});
