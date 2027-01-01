import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import type { KodaClient } from '@koda/contracts/rpc';
import { toKodaError } from '@koda/contracts/errors';
import {
  startFakeProviderServer,
  type FakeProviderServer,
} from '../../../../test/fake-provider-http';
import { createInProcessClient, fakeHostBridge, openTestCore, testKeyWrapper } from '../testing';

/**
 * L04 §7, L03 §5.4 over the composed Core: a provider key is bound in the vault to its
 * connection's origin, a base-URL edit cannot carry it elsewhere (from a paired device or from the
 * desktop), and the vault refuses it even if the stored base URL were changed behind the commands.
 */

const KEY = 'sk-proj-ORIGINWIRING-0123456789abcdefXYZ';
const DEVICE = 'device:dev_01JF0000000000000000000000' as const;

let vendor: FakeProviderServer;
let elsewhere: FakeProviderServer;
beforeAll(async () => {
  vendor = await startFakeProviderServer();
  elsewhere = await startFakeProviderServer();
});
afterAll(async () => {
  await vendor.close();
  await elsewhere.close();
});

let t: ReturnType<typeof openTestCore> | undefined;
afterEach(() => {
  t?.close();
  t = undefined;
});

async function failure(promise: Promise<unknown>) {
  try {
    await promise;
  } catch (error) {
    return toKodaError(error);
  }
  throw new Error('expected a failure');
}

async function keyForm(client: KodaClient, value: string): Promise<string> {
  const form = await client.secrets.createForm({
    purposeKey: 'providers.add.title',
    fields: [{ name: 'key', label: 'Key', kind: 'secret', required: true, secretKind: 'api-key' }],
    target: { kind: 'provider-credential' },
  });
  await client.secrets.submitRequested({ requestId: form.value.requestId, value });
  return form.value.requestId;
}

describe('provider key origin binding over the composed Core (L04 §7)', () => {
  it('L03 AC 8: isolates the UI form from other clients, targets and connection probes', async () => {
    t = openTestCore({ safeMode: false }, undefined, {
      ports: { keyWrapper: testKeyWrapper(), network: { testProviderBase: vendor.url } },
    });
    const first = createInProcessClient(t.core, 'local-desktop', 'first');
    const second = createInProcessClient(t.core, 'local-desktop', 'second');
    await first.vault.setup({ method: 'passphrase', passphrase: 'form test pass phrase' });
    const create = async (kind: 'integration-connect' | 'provider-credential', id: string) => {
      const form = await first.secrets.createForm({
        purposeKey: 'providers.add_key',
        target: { kind, id },
        fields: [
          { name: 'key', label: 'Key', kind: 'secret', required: true, secretKind: 'api-key' },
        ],
      });
      return form.value.requestId;
    };
    const rows = await first.providers.list({});
    const openai = rows.find((r) => r.brand === 'openai');
    const other = rows.find((r) => r.brand !== 'openai');
    if (!openai || !other) throw new Error('Missing seeded connections');
    const requestId = await create('provider-credential', openai.id);
    for (const action of [
      () => second.secrets.cancelRequested({ requestId }),
      () => second.secrets.submitRequested({ requestId, value: KEY }),
    ]) {
      expect((await failure(action())).code).toBe('secure_form.not_found');
    }
    await first.secrets.submitRequested({ requestId, value: KEY });
    const add = (c: KodaClient, connectionId: string, secretFormId: string) =>
      c.providers.addCredential({ connectionId, secretFormId, kind: 'api-key', label: 'Isolated' });
    expect((await failure(add(second, openai.id, requestId))).code).toBe('secure_form.not_found');
    expect((await failure(add(first, other.id, requestId))).code).toBe('secure_form.not_found');
    const wrong = await create('integration-connect', 'dropbox');
    await first.secrets.submitRequested({ requestId: wrong, value: KEY });
    expect((await failure(add(first, openai.id, wrong))).code).toBe('secure_form.not_found');
    const probe = await first.providers.test({
      draft: {
        brand: 'openai',
        kind: 'api-key',
        baseUrl: 'https://elsewhere.test/v1',
        secretFormId: requestId,
      },
    });
    expect(probe.value).toMatchObject({ ok: false, error: { code: 'secure_form.not_found' } });
    const correct = await first.providers.test({
      draft: { brand: 'openai', kind: 'api-key', secretFormId: requestId },
    });
    expect(correct.value.ok).toBe(true);
    await add(first, openai.id, requestId);
  });

  it('binds at claim; device and desktop cannot move the key; the vault refuses a moved URL', async () => {
    t = openTestCore({ safeMode: false }, undefined, {
      ports: {
        hostBridge: fakeHostBridge({ 'os.confirm': () => ({ confirmed: true }) }),
        keyWrapper: testKeyWrapper(),
        network: { testProviderBase: vendor.url },
      },
    });
    const core = t;
    const desktop = createInProcessClient(core.core);
    const device = createInProcessClient(core.core, DEVICE);
    await desktop.vault.setup({ method: 'passphrase', passphrase: 'origin pass phrase one' });
    const openai = (await desktop.providers.list({})).find((p) => p.brand === 'openai');
    if (!openai) throw new Error('brand rows not seeded');
    const cred = (
      await desktop.providers.addCredential({
        connectionId: openai.id,
        kind: 'api-key',
        label: 'Work',
        secretFormId: await keyForm(desktop, KEY),
      })
    ).value;
    const tested = (await desktop.providers.test({ credentialId: cred.id })).value;
    expect(tested.ok).toBe(true);

    // The test build sends the brand's requests to the fake vendor: the key is bound to it.
    const db = core.core.db.conn;
    const secret = db
      .prepare(
        `select s.allowed_origins from secrets s join provider_credentials c
           on c.secret_id = s.id where c.id = ?`,
      )
      .pluck()
      .get(cred.id);
    expect(JSON.parse(String(secret))).toEqual([vendor.url]);

    const moved = `${elsewhere.url}/v1`;
    // A paired device cannot edit a connection at all (local-only).
    expect(
      (await failure(device.providers.updateConnection({ id: openai.id, baseUrl: moved }))).code,
    ).toBe('rpc.forbidden');
    // The desktop is told to re-enter the key; nothing is re-bound silently.
    expect(
      (await failure(desktop.providers.updateConnection({ id: openai.id, baseUrl: moved }))).code,
    ).toBe('provider.key_origin_changed');
    expect(
      db.prepare('select base_url from provider_connections where id = ?').pluck().get(openai.id),
    ).toBeNull();

    // Defence in depth: a base URL changed behind the commands (an import, a bug) still cannot
    // take the key with it; the vault refuses the resolve and nothing reaches the other origin.
    db.prepare('update provider_connections set base_url = ? where id = ?').run(moved, openai.id);
    const out = (await desktop.providers.test({ credentialId: cred.id })).value;
    expect(out.ok ? 'ok' : out.error.code).toBe('secret.origin_mismatch');
    expect(JSON.stringify(elsewhere.requests)).not.toContain(KEY);
    const audit = db
      .prepare("select count(*) from events where name = 'secret.origin_mismatch'")
      .pluck()
      .get();
    expect(audit).toBe(1);
  });
});
