import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { SEEDED_BRANDS, BRANDS } from '@koda/contracts/providers/brands';
import type { KodaClient } from '@koda/contracts/rpc';
import { createMockCore } from '..';
import { roundEffort } from '../../effort';
import { seededConnectionId, seededModelId } from '../providers-seed';

const core = (search = 'live=off&seed=empty') =>
  createMockCore({ params: new URLSearchParams(search) });

beforeEach(() => vi.useFakeTimers());
afterEach(() => vi.useRealTimers());

const keyField = {
  name: 'key',
  label: 'API key',
  kind: 'secret' as const,
  required: true,
  secretKind: 'api-key' as const,
};

/** The Secure Form path of L03 §5.4: form, submit, and the `sfm_` id the key now lives behind. */
async function typedKey(client: KodaClient, key: string) {
  const form = await client.secrets.createForm({
    purposeKey: 'providers.add_key',
    fields: [keyField],
    target: { kind: 'provider-credential' },
  });
  await client.secrets.submitRequested({ requestId: form.value.requestId, value: key });
  return form.value.requestId;
}

describe('mock providers.* (L04 §3)', () => {
  it('L04 §2.1: the Copilot subscription is built in and cannot be duplicated as an API connection', async () => {
    const { client } = core();
    expect((await client.providers.list({})).find((row) => row.brand === 'copilot')).toMatchObject({
      removable: false,
      status: 'disconnected',
      credentials: [],
    });
    await expect(
      client.providers.addConnection({ kind: 'catalog', name: 'Extra', brand: 'copilot' }),
    ).rejects.toMatchObject({ code: 'rpc.invalid_input' });
  });

  it('?seed=empty equals a fresh Core: one disconnected built-in row per seeded brand', async () => {
    const { client } = core();
    const list = await client.providers.list({});
    expect(list.map((row) => row.brand)).toEqual([...SEEDED_BRANDS]);
    expect(list.map((row) => row.name)).toEqual(SEEDED_BRANDS.map((brand) => BRANDS[brand].name));
    for (const row of list) {
      expect(row).toMatchObject({ status: 'disconnected', removable: false, credentials: [] });
      expect(row.models).toEqual([]);
    }
    expect(await client.providers.models({ kind: 'chat' })).toEqual([]);
    expect(await client.providers.defaults({})).toEqual({
      chat: null,
      coding: null,
      fast: null,
      title: null,
      fallback: { modelId: null, enabled: true, allowCrossing: false },
      effort: 'medium',
    });
    expect((await client.providers.discoverLocal({})).value.found).toEqual([]);
  });

  it('the demo seed serves <prv_id>:<slug> models, per-family efforts and honest prices', async () => {
    const { client } = core('live=off');
    const list = await client.providers.list({});
    const anthropic = list.find((row) => row.brand === 'anthropic');
    expect(anthropic?.id).toBe(seededConnectionId('anthropic'));
    expect(anthropic).toMatchObject({
      status: 'connected',
      auth: 'subscription',
      usageState: 'reported',
    });
    expect(anthropic?.plan).toEqual({ name: 'Max 20x', monthlyUsd: null, nameSource: 'user' });
    const openai = list.find((row) => row.brand === 'openai');
    expect(openai).toMatchObject({ usage: [], usageState: 'not-applicable' });
    expect(openai?.credentials[0]).toMatchObject({ label: 'Work key', masked: 'sk-proj-…9c1e' });
    const models = await client.providers.models({ kind: 'chat' });
    const opus = models.find((m) => m.id === seededModelId('anthropic', 'claude-opus-5-5'));
    expect(opus?.efforts).toEqual(['low', 'medium', 'high', 'xhigh', 'max']);
    const routed = models.find((m) => m.slug === 'deepseek/deepseek-v4');
    expect([routed?.inputPricePerMTok, routed?.outputPricePerMTok]).toEqual([null, null]);
    const local = models.find((m) => m.slug === 'qwen3-coder:32b');
    expect([local?.inputPricePerMTok, local?.efforts]).toEqual([0, []]);
    expect((await client.providers.discoverLocal({})).value.found).toEqual([
      { brand: 'ollama', baseUrl: 'http://127.0.0.1:11434', models: 2 },
    ]);
  });

  it('L04 AC 1: a key goes form → vault; the store holds a hint, never the value', async () => {
    const mock = core();
    const key = 'sk-ant-api03-canaryCANARYcanary0042';
    const formId = await typedKey(mock.client, key);
    const anthropic = seededConnectionId('anthropic');
    const credential = await mock.client.providers.addCredential({
      connectionId: anthropic,
      kind: 'api-key',
      label: 'Work key',
      secretFormId: formId,
    });
    expect(credential.value).toMatchObject({ masked: 'sk-ant-…0042', isDefault: true });
    const list = await mock.client.providers.list({});
    expect(JSON.stringify(list)).not.toContain('canary');
    expect(JSON.stringify([...mock.state.providers.forms.values()])).not.toContain('canary');
    // A form is claimed once.
    await expect(
      mock.client.providers.addCredential({
        connectionId: anthropic,
        kind: 'api-key',
        label: 'Again',
        secretFormId: formId,
      }),
    ).rejects.toMatchObject({ code: 'secret.not_found' });
  });

  it('L04 AC 2: providers.test reports 401 → auth_failed (credential error), 200 → ok', async () => {
    const { client } = core();
    const bad = await typedKey(client, 'sk-invalid-0123456789abcdef');
    const draft = await client.providers.test({
      draft: { brand: 'openai', kind: 'api-key', secretFormId: bad },
    });
    expect(draft.value).toMatchObject({ ok: false, error: { code: 'provider.auth_failed' } });
    const slow = await typedKey(client, 'sk-timeout-0123456789abcdef');
    expect(
      (
        await client.providers.test({
          draft: { brand: 'openai', kind: 'api-key', secretFormId: slow },
        })
      ).value,
    ).toMatchObject({ ok: false, error: { code: 'provider.timeout' } });
    const good = await typedKey(client, 'sk-proj-0123456789abcdefWXYZ');
    expect(
      (
        await client.providers.test({
          draft: { brand: 'openai', kind: 'api-key', secretFormId: good },
        })
      ).value,
    ).toEqual({ ok: true, latencyMs: 420, models: 2 });
    const credential = await client.providers.addCredential({
      connectionId: seededConnectionId('openai'),
      kind: 'api-key',
      label: 'Work key',
      secretFormId: bad,
    });
    await client.providers.test({ credentialId: credential.value.id });
    const openai = (await client.providers.list({})).find((row) => row.brand === 'openai');
    expect(openai?.credentials[0]).toMatchObject({
      status: 'error',
      lastError: 'provider.auth_failed',
    });
    expect(openai?.status).toBe('error');
  });

  it('a first connect syncs, enables and fills the chat and coding defaults (L04 §5.4, §5.8)', async () => {
    const { client } = core();
    await client.providers.addCredential({
      connectionId: seededConnectionId('anthropic'),
      kind: 'api-key',
      label: 'Work key',
      secretFormId: await typedKey(client, 'sk-ant-0123456789abcdef'),
    });
    const enabled = await client.providers.models({ kind: 'chat', enabledOnly: true });
    expect(enabled.map((m) => m.slug)).toEqual([
      'claude-opus-5-5',
      'claude-sonnet-5-5',
      'claude-haiku-5-5',
    ]);
    const defaults = await client.providers.defaults({});
    expect(defaults.chat).toBe(seededModelId('anthropic', 'claude-opus-5-5'));
    expect(defaults.coding).toBe(defaults.chat);
    const again = await client.providers.syncModels({
      connectionId: seededConnectionId('anthropic'),
    });
    expect(again.value).toEqual({ added: 0, removed: 0, updated: 0 });
  });

  it('L04 AC 25: a brand without a program of its vendor refuses a subscription', async () => {
    const { client } = core();
    await expect(
      client.providers.addCredential({
        connectionId: seededConnectionId('deepseek'),
        kind: 'cli',
        label: 'Login',
      }),
    ).rejects.toMatchObject({ code: 'provider.subscription_unsupported' });
  });

  it('L04 AC 40: removeCredential of a pinned credential is in_use, then force unpins', async () => {
    const mock = core('live=off');
    const credential = mock.state.providers.credentials[0];
    const agent = mock.state.agents[0];
    if (!credential || !agent) throw new Error('demo seed');
    mock.state.putAgent({ ...agent, credentialId: credential.id });
    await expect(
      mock.client.providers.removeCredential({ id: credential.id }),
    ).rejects.toMatchObject({
      code: 'provider.in_use',
    });
    const removed = await mock.client.providers.removeCredential({
      id: credential.id,
      force: true,
    });
    expect(removed.value.unpinnedAgents).toEqual([agent.id]);
    expect(mock.state.agent(agent.id).credentialId).toBeNull();
  });

  it('L04 AC 6: resolveEffort rounds by ladder distance, ties lower, never to none', () => {
    expect(roundEffort('max', ['low', 'medium', 'high'])).toBe('high');
    expect(roundEffort('minimal', ['none', 'low'])).toBe('low');
    expect(roundEffort('medium', [])).toBeNull();
    expect(roundEffort('xhigh', ['high', 'max'])).toBe('high');
    expect(roundEffort('max', ['low', 'ultra'])).toBe('low');
    expect(roundEffort('ultra', ['low', 'max'])).toBe('max');
  });

  it('L04 AC 7: a model without max rounds the saved level and reports adjusted', async () => {
    const { client } = core('live=off');
    const grok = seededModelId('xai', 'grok-4.7');
    expect(await client.providers.resolveEffort({ modelId: grok, effort: 'max' })).toEqual({
      effective: 'high',
      adjusted: true,
    });
    const local = seededModelId('ollama', 'qwen3-coder:32b');
    expect(await client.providers.resolveEffort({ modelId: local, effort: 'max' })).toEqual({
      effective: null,
      adjusted: false,
    });
  });

  it('setDefault refuses a model of a connection that is not connected (model.unavailable)', async () => {
    const { client } = core('live=off');
    const routed = seededModelId('openrouter', 'deepseek/deepseek-v4');
    await expect(
      client.providers.setDefault({ role: 'chat', modelId: routed }),
    ).rejects.toMatchObject({ code: 'model.unavailable' });
    const sonnet = seededModelId('anthropic', 'claude-sonnet-5-5');
    const set = await client.providers.setDefault({ role: 'coding', modelId: sonnet });
    expect(set.value.coding).toBe(sonnet);
    expect(
      (await client.providers.setDefault({ role: 'title', modelId: null })).value.title,
    ).toBeNull();
  });

  it('pullModel relays three progress frames on the mock clock, then syncs (L04 AC 18)', async () => {
    const mock = core('live=off');
    const ollama = seededConnectionId('ollama');
    const { value } = await mock.client.providers.pullModel({
      connectionId: ollama,
      slug: 'gemma4:4b',
    });
    const frames: unknown[] = [];
    const stream = await mock.client.providers.pullProgress({ jobId: value.jobId });
    const done = (async () => {
      for await (const frame of stream) frames.push(frame);
    })();
    await vi.advanceTimersByTimeAsync(1_500);
    await done;
    expect(frames.map((frame) => (frame as { type: string }).type)).toEqual([
      'snapshot',
      'snapshot',
      'snapshot',
      'snapshot',
      'end',
    ]);
    const models = await mock.client.providers.models({ connectionId: ollama, kind: 'chat' });
    expect(models.find((m) => m.slug === 'gemma4:4b')?.enabled).toBe(true);
    await expect(
      mock.client.providers.pullModel({ connectionId: seededConnectionId('openai'), slug: 'x' }),
    ).rejects.toMatchObject({ code: 'provider.not_local' });
  });

  it('matches the real Core where L04 §3 is silent: pull needs a local default credential', async () => {
    const { client } = core();
    await expect(
      client.providers.pullModel({ connectionId: seededConnectionId('ollama'), slug: 'x' }),
    ).rejects.toMatchObject({ code: 'provider.not_local' });
  });

  it('L04 §3: resolveEffort of a model without a row answers null, not the saved level', async () => {
    const { client } = core();
    expect(
      await client.providers.resolveEffort({ modelId: 'prv_unknown:model', effort: 'high' }),
    ).toEqual({ effective: null, adjusted: false });
  });

  it('L04 §7: never-allowed hosts are invalid_url, a public http URL with a key insecure_url', async () => {
    const { client } = core();
    for (const baseUrl of [
      'http://169.254.169.254',
      'http://[::ffff:a9fe:a9fe]/v1',
      'http://0.0.0.0:8080',
      'http://metadata.google.internal',
      'https://user:pw@example.com',
    ])
      await expect(
        client.providers.addConnection({ kind: 'custom', name: baseUrl, baseUrl }),
      ).rejects.toMatchObject({ code: 'provider.invalid_url' });
    const lan = await client.providers.addConnection({
      kind: 'custom',
      name: 'LAN',
      baseUrl: 'http://192.168.1.20:11434/v1/',
    });
    expect(lan.value.baseUrl).toBe('http://192.168.1.20:11434/v1');
    const pub = await client.providers.addConnection({
      kind: 'custom',
      name: 'Public',
      baseUrl: 'http://api.example.com/v1',
    });
    await expect(
      client.providers.addCredential({
        connectionId: pub.value.id,
        kind: 'api-key',
        label: 'K',
        secretFormId: await typedKey(client, 'sk-proj-0123456789abcdef'),
      }),
    ).rejects.toMatchObject({ code: 'provider.insecure_url' });
  });

  it('L04 §4.1: a saved key answers untested, then the system test sets ok or error', async () => {
    const { client } = core();
    const saved = await client.providers.addCredential({
      connectionId: seededConnectionId('xai'),
      kind: 'api-key',
      label: 'Wrong',
      secretFormId: await typedKey(client, 'xai-invalid-0123456789abcdef'),
    });
    expect(saved.value.status).toBe('untested');
    const row = (await client.providers.list({})).find((p) => p.brand === 'xai');
    expect(row?.credentials[0]).toMatchObject({
      status: 'error',
      lastError: 'provider.auth_failed',
    });
    // A failing test starts no first sync (§5.4 "on connect" follows a passing test).
    expect(row?.models).toEqual([]);
  });

  it('setModelOverride accepts a catalogue key no connection lists yet (as the real Core)', async () => {
    const { client } = core();
    const set = await client.providers.setModelOverride({
      catalogueKey: 'anthropic/claude-haiku-5-5',
      patch: { contextWindow: 150_000 },
    });
    expect(set.value.contextWindow).toBe(150_000);
    await expect(
      client.providers.setModelOverride({
        catalogueKey: 'anthropic/claude-haiku-5-5',
        patch: { efforts: ['high'], defaultEffort: 'low' },
      }),
    ).rejects.toMatchObject({ code: 'provider.override_invalid' });
  });
});
