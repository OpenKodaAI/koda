import { Buffer } from 'node:buffer';
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import type { KodaClient } from '@koda/contracts/rpc';
import {
  OPENAI_LIST,
  defaultRoutes,
  startFakeProviderServer,
  type FakeProviderServer,
  type FakeRoute,
} from '../../../../test/fake-provider-http';
import {
  createInProcessClient,
  fakeHostBridge,
  openTestCore,
  testKeyWrapper,
  type TestCoreOptions,
} from '../testing';

/**
 * M2 compose (breakdown §2.5): catalogue, usage, provider-net, providers and model-policy wired
 * with their real ports, driven through the router against the fake provider server (L28 §5.3).
 */

const KEY = 'sk-proj-WIRINGCANARY-0123456789abcdefQRST';

/** OpenAI's list with two current (not deprecated) slugs of the bundled catalogue: the first sync
 * enables them (L04 §5.4 step 4). */
const KNOWN_OPENAI: FakeRoute = (r) =>
  r.method === 'GET' && r.path.split('?')[0] === '/v1/models'
    ? {
        status: 200,
        json: {
          ...OPENAI_LIST,
          data: ['gpt-5.5', 'gpt-5.4-mini'].map((id) => ({
            id,
            object: 'model',
            created: 0,
            owned_by: 'openai',
          })),
        },
      }
    : undefined;

/** A custom endpoint on its own path that lists the fake models (until a case scripts a 404). */
const NO_LIST: FakeRoute = (r) =>
  r.method === 'GET' && r.path.split('?')[0] === '/nolist/v1/models'
    ? { status: 200, json: OPENAI_LIST }
    : undefined;

let server: FakeProviderServer;
beforeAll(async () => {
  server = await startFakeProviderServer([KNOWN_OPENAI, NO_LIST, ...defaultRoutes]);
});
afterAll(() => server.close());

let t: ReturnType<typeof openTestCore> | undefined;
afterEach(() => {
  t?.close();
  t = undefined;
  server.requests.length = 0;
});

function open(options: { safeMode?: boolean; ports?: TestCoreOptions['ports'] } = {}) {
  t = openTestCore({ safeMode: options.safeMode ?? false }, undefined, {
    ports: {
      hostBridge: fakeHostBridge({ 'os.confirm': () => ({ confirmed: true }) }),
      keyWrapper: testKeyWrapper(),
      network: { testProviderBase: server.url },
      ...options.ports,
    },
  });
  return { t, client: createInProcessClient(t.core) };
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

function filesUnder(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const path = join(dir, name);
    return statSync(path).isDirectory() ? filesUnder(path) : [path];
  });
}

const count = (core: NonNullable<typeof t>, sql: string, ...args: unknown[]) =>
  core.core.db.conn
    .prepare(sql)
    .pluck()
    .get(...args) as number;

describe('providers over the composed Core and the fake provider (M2 §2.5)', () => {
  it('BYOK: key through the Secure Form, test, sync, chat default; the key only in the auth header', async () => {
    const { t: core, client } = open();
    await client.vault.setup({ method: 'passphrase', passphrase: 'wiring pass phrase one' });
    const openai = (await client.providers.list({})).find((p) => p.brand === 'openai');
    if (!openai) throw new Error('brand rows not seeded');

    const draft = await client.providers.test({
      draft: { brand: 'openai', kind: 'api-key', secretFormId: await keyForm(client, KEY) },
    });
    expect(draft.value).toMatchObject({ ok: true, models: 2 });
    const cred = (
      await client.providers.addCredential({
        connectionId: openai.id,
        kind: 'api-key',
        label: 'Work',
        secretFormId: await keyForm(client, KEY),
      })
    ).value;
    expect((await client.providers.test({ credentialId: cred.id })).value).toMatchObject({
      ok: true,
    });
    await client.providers.syncModels({ connectionId: openai.id });
    const enabled = await client.providers.models({ connectionId: openai.id, enabledOnly: true });
    expect(enabled.map((m) => m.slug).sort()).toEqual(['gpt-5.4-mini', 'gpt-5.5']);
    // R99: the first connect sets `chat`/`coding` to the connection's first enabled flagship.
    await expect
      .poll(async () => (await client.providers.defaults({})).chat)
      .toMatch(new RegExp(`^${openai.id}:`));
    const listed = (await client.providers.list({})).find((p) => p.id === openai.id);
    expect(listed).toMatchObject({ status: 'connected', maskedKey: 'sk-proj-…QRST' });

    // The key went out only as the bearer header of the connection's own requests.
    const sent = server.requests.filter((r) => JSON.stringify(r).includes(KEY));
    expect(sent.length).toBeGreaterThan(0);
    for (const r of sent) {
      expect(r.headers['authorization']).toBe(`Bearer ${KEY}`);
      const { authorization: _auth, ...rest } = r.headers;
      expect(JSON.stringify({ ...r, headers: rest })).not.toContain(KEY);
    }
    const logs = JSON.stringify(core.sink.records);
    const dataDir = core.dataDir;
    core.core.close();
    expect(logs).not.toContain(KEY);
    for (const file of filesUnder(dataDir)) {
      expect(readFileSync(file).includes(Buffer.from(KEY)), file).toBe(false);
    }
  }, 60_000);

  it('maps a 401 to provider.auth_failed and stores only the code', async () => {
    const { t: core, client } = open();
    const conn = (
      await client.providers.addConnection({
        kind: 'custom',
        name: 'Custom',
        // Its own path, so the scripted replies never reach another case.
        baseUrl: `${server.url}/denied/v1`,
      })
    ).value;
    const cred = (
      await client.providers.addCredential({ connectionId: conn.id, kind: 'none', label: 'Open' })
    ).value;
    const denied = { status: 401, json: { error: { message: 'bad key' } } };
    // The system test after the save may take the first scripted reply; this test gets the next.
    server.script('GET', '/denied/v1/models', denied, denied);
    const out = (await client.providers.test({ credentialId: cred.id })).value;
    expect(out.ok ? 'ok' : out.error.code).toBe('provider.auth_failed');
    expect(
      core.core.db.conn
        .prepare('select last_error from provider_credentials where id = ?')
        .pluck()
        .get(cred.id),
    ).toBe('provider.auth_failed');
  });

  it('custom endpoint without /models: the 1-token test writes exactly one ledger row', async () => {
    const { t: core, client } = open();
    const conn = (
      await client.providers.addConnection({
        kind: 'custom',
        name: 'No list',
        // Its own path, so no other case or boot probe shares its scripted replies.
        baseUrl: `${server.url}/nolist/v1`,
      })
    ).value;
    const cred = (
      await client.providers.addCredential({ connectionId: conn.id, kind: 'none', label: 'Open' })
    ).value;
    // The save runs a system test in the background and, once it passes, the first sync (L04
    // §5.4 "on connect"). Both list `/models`; the scripted 404 below must reach the user's test,
    // not one of them, so wait until that chain has finished: the sync stamps `models_synced_at`
    // in its last write. Without this wait a slow runner (Windows CI) let the sync take the 404.
    await expect
      .poll(() =>
        core.core.db.conn
          .prepare('select models_synced_at from provider_connections where id = ?')
          .pluck()
          .get(conn.id),
      )
      .not.toBeNull();
    // A custom connection enables nothing by itself (no catalogue match): the user picks one.
    const [first] = await client.providers.models({ connectionId: conn.id });
    if (!first) throw new Error('nothing listed');
    await client.providers.setModelEnabled({ modelId: first.id, enabled: true });
    const before = count(core, 'select count(*) from usage_events');
    const listings = () => server.requests.filter((r) => r.path === '/nolist/v1/models').length;
    const listedBefore = listings();
    server.script('GET', '/nolist/v1/models', { status: 404, json: { error: 'not found' } });
    const tested = (await client.providers.test({ credentialId: cred.id })).value;
    expect(tested).toMatchObject({ ok: true, models: 0 });
    // Only the user's test listed after the script: nothing else could take the 404.
    expect(listings() - listedBefore).toBe(1);
    expect(count(core, 'select count(*) from usage_events') - before).toBe(1);
    const row = core.core.db.conn
      .prepare(
        `select purpose, source, provider_id, credential_id, model_id, cost_micro, calls
           from usage_events order by at desc limit 1`,
      )
      .get();
    expect(row).toEqual({
      purpose: 'connection-test',
      source: 'api',
      provider_id: conn.id,
      credential_id: cred.id,
      model_id: first.id,
      // No catalogue entry for a custom endpoint: the price is unknown, never invented.
      cost_micro: null,
      calls: 1,
    });
  });

  it('safe mode opens no socket and arms no provider timer; a normal boot runs discovery', async () => {
    const safe = open({ safeMode: true });
    safe.t.clock.advance(24 * 60 * 60_000);
    await new Promise((resolve) => setImmediate(resolve));
    expect(server.requests).toEqual([]);
    expect(await safe.client.providers.list({})).toEqual([]);
    safe.t.close();
    t = undefined;

    open();
    await expect.poll(() => server.requests.map((r) => r.path)).toContain('/api/version');
  });
});
