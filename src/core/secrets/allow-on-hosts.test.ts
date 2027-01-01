import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { fakeHostBridge, type FakeHostBridge } from '../api/testing';
import { migratedTestDb, type MigratedTestDb } from '../db/testing';
import type { Secrets } from './create-secrets';
import { eventRows, secretsHarness } from './test-harness';

const P = 'local-desktop' as const;
const PASSWORD = 'canary-password-for-the-shop';
const LOGIN = JSON.stringify({ username: 'ada', password: PASSWORD });

let t: MigratedTestDb;
let s: Secrets;
let bridge: FakeHostBridge;
let yes = true;
beforeEach(async () => {
  t = migratedTestDb();
  yes = true;
  bridge = fakeHostBridge({ 'os.confirm': () => ({ confirmed: yes }) });
  s = secretsHarness(t, { bridge });
  await s.api.vaultSetup({ method: 'passphrase', passphrase: 'correct horse battery' }, P);
});
afterEach(() => {
  s.close();
  t.close();
});

async function add(kind: 'api-key' | 'login') {
  const sites = kind === 'login' ? { allowedOrigins: ['https://shop.example'] } : {};
  const { value } = await s.api.setSecret({ kind, label: 'Shop', value: LOGIN, ...sites }, P);
  return value.ref.slice('secret://'.length) as `sec_${string}`;
}
const allowed = async (id: string) =>
  (await s.api.listSecrets({})).items.find((one) => one.id === id)?.allowOnHosts;
const asked = () => bridge.calls.filter(({ method }) => method === 'os.confirm');
const changes = () => eventRows(t.db).filter(({ name }) => name === 'secret.updated');

describe('secrets.setAllowOnHosts (L03 §5.3)', () => {
  it('L03 AC 33: a device may not, and only a sign-in may leave', async () => {
    const [login, key] = [await add('login'), await add('api-key')];
    const device = 'device:dev_01JF0000000000000000000000' as const;
    const agent = 'agent:agt_01JF0000000000000000000000' as const;
    for (const who of [device, agent])
      await expect(s.api.setAllowOnHosts({ id: login, allow: true }, who)).rejects.toMatchObject({
        code: 'rpc.forbidden',
      });
    await expect(s.api.setAllowOnHosts({ id: key, allow: true }, P)).rejects.toMatchObject({
      code: 'secret.kind_not_host_allowed',
    });
    expect(asked()).toEqual([]);
    expect(changes()).toEqual([]);
  });

  it('L03 AC 33: turning it on shows the risk and writes one audit event', async () => {
    const id = await add('login');
    expect(await allowed(id)).toBe(false);
    await s.api.setAllowOnHosts({ id, allow: true }, P);
    expect(asked()).toMatchObject([
      {
        params: {
          titleKey: 'computer.vault_on_host_title',
          detailKey: 'computer.vault_on_host_risk',
          params: { label: 'Shop' },
        },
      },
    ]);
    expect(await allowed(id)).toBe(true);
    expect(changes()).toMatchObject([{ audit: 1 }]);
    expect(changes()[0]?.payload).not.toContain(PASSWORD);
    expect(JSON.parse(changes()[0]!.payload)).toMatchObject({ secretId: id, allowOnHosts: true });

    // What is on already asks nothing, and says nothing new.
    await s.api.setAllowOnHosts({ id, allow: true }, P);
    expect(asked()).toHaveLength(1);
    expect(changes()).toHaveLength(1);

    // Turning it off is never held up by a window.
    await s.api.setAllowOnHosts({ id, allow: false }, P);
    expect(asked()).toHaveLength(1);
    expect(await allowed(id)).toBe(false);
    expect(changes()).toHaveLength(2);
    expect(JSON.parse(changes()[1]!.payload)).toMatchObject({ allowOnHosts: false });
  });

  it('L03 §5.3: a no changes nothing', async () => {
    const id = await add('login');
    yes = false;
    await expect(s.api.setAllowOnHosts({ id, allow: true }, P)).rejects.toMatchObject({
      code: 'rpc.cancelled',
    });
    expect(await allowed(id)).toBe(false);
    expect(changes()).toEqual([]);
  });

  it('L03 §5.3: an entry that stops being a sign-in stays at home', async () => {
    const id = await add('login');
    await s.api.setAllowOnHosts({ id, allow: true }, P);
    const allowedOrigins = ['https://shop.example'];
    await s.api.setSecret({ id, kind: 'login', label: 'S', value: LOGIN, allowedOrigins }, P);
    expect(await allowed(id)).toBe(true);
    await s.api.setSecret({ id, kind: 'api-key', label: 'Key', value: 'x'.repeat(20) }, P);
    expect(await allowed(id)).toBe(false);
  });
});
