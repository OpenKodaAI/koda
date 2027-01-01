import { join } from 'node:path';
import Database from 'better-sqlite3';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { keyForm } from './key-form';
import type { KodaClient } from '@koda/contracts/rpc';
import { REAL_CORE_LEG, realTransport, type ContractBackend } from './transport';

/**
 * The network cases of package B over the real Core (L04 §5.5, §5.4, §5.8; L28 §5.3, §5.4): the
 * spawned Core is the test build, and `KODA_TEST_PROVIDER_BASE` points every brand at the fake
 * provider server of the backend. Real leg only: the mock Core makes no network calls.
 */

const KEY = 'sk-proj-NETCANARY-0123456789ABCDEF';

describe.runIf(REAL_CORE_LEG)('providers network (package B + D) — real leg', () => {
  let backend: ContractBackend;
  let client: KodaClient;
  let base: string;

  const ledger = () => {
    const db = new Database(join(backend.dataDir ?? '', 'koda.db'), {
      readonly: true,
      fileMustExist: true,
    });
    try {
      return db
        .prepare(
          `select purpose, source, provider_id, credential_id, model_id, cost_micro, calls
             from usage_events order by at`,
        )
        .all();
    } finally {
      db.close();
    }
  };

  beforeAll(async () => {
    backend = await realTransport('fresh');
    client = backend.client;
    if (!backend.provider) throw new Error('the real leg runs with a fake provider server');
    base = backend.provider.url;
    await client.vault.setup({ method: 'passphrase', passphrase: 'correct horse battery staple' });
  }, 60_000);
  afterAll(() => backend.close());

  it('L04 §5.5: a draft test answers 401 as provider.auth_failed and 200 with the model count', async () => {
    backend.provider?.script('GET', '/denied/v1/models', {
      status: 401,
      json: { error: { message: 'invalid api key' } },
    });
    const denied = await client.providers.test({
      draft: {
        brand: 'custom',
        kind: 'api-key',
        baseUrl: `${base}/denied/v1`,
        secretFormId: await keyForm(client, KEY),
      },
    });
    expect(denied.value).toMatchObject({ ok: false, error: { code: 'provider.auth_failed' } });
    const ok = await client.providers.test({
      draft: { brand: 'openai', kind: 'api-key', secretFormId: await keyForm(client, KEY) },
    });
    expect(ok.value).toMatchObject({ ok: true, models: 2 });
  });

  it('L04 §5.4: a saved key tests, syncs the listed models, and never leaves the auth header', async () => {
    const openai = (await client.providers.list({})).find((p) => p.brand === 'openai');
    if (!openai) throw new Error('no openai row');
    const saved = await client.providers.addCredential({
      connectionId: openai.id,
      kind: 'api-key',
      label: 'Work',
      secretFormId: await keyForm(client, KEY),
    });
    const tested = await client.providers.test({ credentialId: saved.value.id });
    expect(tested.value).toMatchObject({ ok: true, models: 2 });
    await client.providers.syncModels({ connectionId: openai.id });
    const models = await client.providers.models({ connectionId: openai.id });
    expect(models.map((m) => m.slug).sort()).toEqual(['fake-model', 'fake-model-mini']);
    const list = await client.providers.list({});
    expect(list.find((p) => p.id === openai.id)?.status).toBe('connected');
    // Canary (L03 §5.6): the key reached the vendor only as the bearer token.
    for (const request of backend.provider?.requests ?? []) {
      const { authorization, ...rest } = request.headers;
      expect(JSON.stringify([request.path, request.body, rest])).not.toContain(KEY);
      if (authorization !== undefined) expect(authorization).toBe(`Bearer ${KEY}`);
    }
    expect(JSON.stringify(backend.calls.map((c) => c.output))).not.toContain(KEY);
  });

  it('L04 §5.5: a custom endpoint without /models is tested with one token: exactly one ledger row', async () => {
    const conn = await client.providers.addConnection({
      kind: 'custom',
      name: 'Fake custom',
      baseUrl: `${base}/v1`,
    });
    const cred = await client.providers.addCredential({
      connectionId: conn.value.id,
      kind: 'none',
      label: 'Open',
    });
    await client.providers.syncModels({ connectionId: conn.value.id });
    const [first] = await client.providers.models({ connectionId: conn.value.id });
    if (!first) throw new Error('nothing listed');
    await client.providers.setModelEnabled({ modelId: first.id, enabled: true });
    // The same models, now behind a path that answers /models with 404.
    await client.providers.updateConnection({ id: conn.value.id, baseUrl: `${base}/nolist/v1` });
    const before = ledger().length;
    const tested = await client.providers.test({ credentialId: cred.value.id });
    expect(tested.value).toMatchObject({ ok: true, models: 0 });
    const rows = ledger();
    expect(rows.length - before).toBe(1);
    expect(rows.at(-1)).toEqual({
      purpose: 'connection-test',
      source: 'api',
      provider_id: conn.value.id,
      credential_id: cred.value.id,
      model_id: first.id,
      cost_micro: null,
      calls: 1,
    });
  });

  it('streams keep their error code over the WebSocket (rpc.not_found)', async () => {
    const code = async () => {
      try {
        const stream = await client.providers.pullProgress({
          jobId: 'job_01JF0000000000000000000099',
        });
        await stream.next();
        return 'ok';
      } catch (error) {
        return (error as { code?: string }).code;
      }
    };
    expect(await code()).toBe('rpc.not_found');
  });
});
