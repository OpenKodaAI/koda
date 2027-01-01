import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { ModelProfile } from '@koda/contracts/entities/model';
import type { ProviderNet as NetModule } from '../provider-net';
import { migratedTestDb, type MigratedTestDb } from '../db/testing';
import { KodaError } from '../kernel';
import { providerNetOf, type NetPeer } from './net-adapter';
import type { DefaultsHooks, NetTarget } from './ports';
import { inferredProfile } from './profiles';
import { fakeCatalogue, providersHarness } from './test-harness';

/**
 * The ports this module offers and consumes once composed (M2 breakdown §2.5): the withdrawal
 * hook of model-policy, provider-net's `ModelTargets`, and the adapter onto provider-net.
 */

const LOCAL = { principal: 'local-desktop' as const };
const known = (slug: string): ModelProfile => ({
  ...inferredProfile({ slug, contextWindow: 200_000 }),
  family: 'gpt',
  tier: 'flagship',
  tools: true,
});

let db: MigratedTestDb;
let h: ReturnType<typeof providersHarness>;
const withdrawn: string[][] = [];

beforeEach(() => {
  db = migratedTestDb();
  withdrawn.length = 0;
  const defaults: DefaultsHooks = {
    onConnectionRemoved: () => {},
    onFirstConnected: () => {},
    onModelsUsable: () => {},
    onModelsWithdrawn: (_tx, ids) => {
      withdrawn.push([...ids]);
    },
  };
  h = providersHarness(db, {
    catalogue: fakeCatalogue({ 'openai/gpt-a': known('gpt-a'), 'openai/gpt-b': known('gpt-b') })
      .lookup,
    defaults,
  });
  h.providers.start({ safeMode: false });
});
afterEach(async () => {
  h.providers.stop();
  await h.providers.settled();
  db.close();
});

async function connected(listing: string[]): Promise<string> {
  h.net.state.listing = listing.map((slug) => ({ slug }));
  const conn = h.providers.facade.list({}, LOCAL).find((p) => p.brand === 'openai');
  if (!conn) throw new Error('no openai row');
  h.providers.facade.addCredential(
    {
      connectionId: conn.id,
      kind: 'api-key',
      label: 'Main',
      secretFormId: h.vault.form('sk-proj-0123456789abcdef'),
    },
    LOCAL,
  );
  await h.providers.settled();
  return conn.id;
}

describe('model-policy withdrawal hook (L04 §5.8)', () => {
  it('runs for a model the user disables and for models a sync no longer lists', async () => {
    const id = await connected(['gpt-a', 'gpt-b']);
    h.providers.facade.setModelEnabled({ modelId: `${id}:gpt-a`, enabled: false }, LOCAL);
    expect(withdrawn).toEqual([[`${id}:gpt-a`]]);
    h.providers.facade.setModelEnabled({ modelId: `${id}:gpt-a`, enabled: true }, LOCAL);
    expect(withdrawn).toHaveLength(1);
    h.net.state.listing = [{ slug: 'gpt-a' }];
    await h.providers.facade.syncModels({ connectionId: id }, LOCAL);
    expect(withdrawn).toEqual([[`${id}:gpt-a`], [`${id}:gpt-b`]]);
  });
});

describe("provider-net's ModelTargets", () => {
  it('resolves an enabled model to its connection, selected credential and source', async () => {
    const id = await connected(['gpt-a', 'gpt-b']);
    const target = await h.providers.targets.target(`${id}:gpt-a`);
    expect(target).toMatchObject({
      modelId: `${id}:gpt-a`,
      slug: 'gpt-a',
      source: 'api',
      connection: { id, brand: 'openai', baseUrl: null, kind: 'catalog', name: 'OpenAI' },
      credential: { kind: 'api-key' },
    });
    expect(target.credential?.secretRef).toMatch(/^secret:\/\/sec_/);
    expect(() => h.providers.targets.target(`${id}:nope`)).toThrow('provider.model_not_found');
    h.providers.facade.setModelEnabled({ modelId: `${id}:gpt-b`, enabled: false }, LOCAL);
    expect(() => h.providers.targets.target(`${id}:gpt-b`)).toThrow('model.unavailable');
  });
});

/** A recording provider-net peer: each method answers what the case sets. */
function peer(over: Partial<NetPeer> = {}) {
  const calls: unknown[][] = [];
  const net: NetPeer = {
    probe: (input) => {
      calls.push(['probe', input]);
      return Promise.resolve({ ok: true, latencyMs: 5, models: 2 });
    },
    listModels: (...args) => {
      calls.push(['listModels', ...args]);
      return Promise.resolve([
        { slug: 'chat-1', name: 'Chat', contextWindow: 1000, tools: true },
        { slug: 'embed-1', kind: 'embedding' },
      ]);
    },
    discoverLocal: () =>
      Promise.resolve([
        { server: 'ollama', brand: 'ollama', baseUrl: 'http://127.0.0.1:11434', models: [] },
      ]),
    keyOrigin: (connection) => new URL(connection.baseUrl ?? 'https://brand.default').origin,
    checkBaseUrl: (raw) => ({
      url: raw,
      origin: new URL(raw).origin,
      host: new URL(raw).hostname,
      addressClass: undefined,
      loopback: false,
    }),
    pull: (...args: Parameters<NetModule['pull']>) => {
      calls.push(['pull', args[0], args[1]]);
      args[2].onProgress({ status: 'pulling', completedBytes: null, totalBytes: 10 });
      return Promise.resolve();
    },
    openRouterKey: () => Promise.resolve({ limitUsd: 10, usageUsd: 2, limitReset: 'yearly' }),
    ...over,
  };
  return { net, calls };
}

const TARGET: NetTarget = {
  connectionId: 'prv_01JF0000000000000000000001',
  credentialId: 'crd_01JF0000000000000000000001',
  brand: 'openai',
  baseUrl: 'https://api.openai.com/v1',
  credentialKind: 'api-key',
  secret: 'secret://sec_01JF0000000000000000000001',
};

describe('the adapter onto provider-net', () => {
  it('sends the brand default as null, a stored URL as is, and the key as a reference', async () => {
    const { net, calls } = peer();
    const port = providerNetOf(net);
    await port.listModels(TARGET, { timeoutMs: 15_000 });
    await port.listModels(
      { ...TARGET, brand: 'custom', baseUrl: 'http://10.0.0.5:8080/v1', credentialKind: 'none' },
      { timeoutMs: 15_000 },
    );
    expect(calls).toEqual([
      [
        'listModels',
        { id: TARGET.connectionId, brand: 'openai', baseUrl: null, kind: 'catalog' },
        { id: TARGET.credentialId, kind: 'api-key', secretRef: TARGET.secret },
      ],
      [
        'listModels',
        {
          id: TARGET.connectionId,
          brand: 'custom',
          baseUrl: 'http://10.0.0.5:8080/v1',
          kind: 'custom',
        },
        { id: TARGET.credentialId, kind: 'none', secretRef: TARGET.secret },
      ],
    ]);
    expect(await port.listModels(TARGET, { timeoutMs: 1 })).toEqual([
      { slug: 'chat-1', name: 'Chat', contextWindow: 1000, tools: true },
      { slug: 'embed-1', embedding: true },
    ]);
  });

  it('throws a failed probe and builds the 1-token model from the fallback', async () => {
    const error = new KodaError('provider.auth_failed');
    const failing = peer({ probe: () => Promise.resolve({ ok: false, error }) });
    await expect(providerNetOf(failing.net).probe(TARGET, { timeoutMs: 20_000 })).rejects.toBe(
      error,
    );
    const { net, calls } = peer();
    const profile = known('gpt-a');
    const out = await providerNetOf(net).probe(
      { ...TARGET, credentialKind: 'local', brand: 'ollama', baseUrl: 'http://127.0.0.1:11434' },
      { timeoutMs: 3_000, fallback: { slug: 'gpt-a', profile } },
    );
    expect(out).toEqual({ latencyMs: 5, models: 2 });
    expect(calls[0]?.[1]).toMatchObject({
      timeoutMs: 3_000,
      connection: { kind: 'local', baseUrl: null },
      oneTokenModel: { modelId: `${TARGET.connectionId}:gpt-a`, slug: 'gpt-a', source: 'local' },
    });
  });

  it('maps OpenRouter key info, discovery counts and pull progress', async () => {
    const { net, calls } = peer({
      probe: () =>
        Promise.resolve({
          ok: true,
          latencyMs: 1,
          models: 0,
          openRouterKey: { limitUsd: null, usageUsd: 1.5, limitReset: 'monthly' },
        }),
    });
    const port = providerNetOf(net);
    expect(await port.probe(TARGET, { timeoutMs: 1 })).toEqual({
      latencyMs: 1,
      models: 0,
      openRouterKey: { limit: null, usage: 1.5, limitReset: 'monthly' },
    });
    // An unknown reset period is no window period.
    expect(await port.openRouterKey(TARGET)).toEqual({ limit: 10, usage: 2, limitReset: null });
    expect(await port.discoverLocal()).toEqual([
      { server: 'ollama', baseUrl: 'http://127.0.0.1:11434', models: 0 },
    ]);
    const reports: unknown[] = [];
    await port.pull(TARGET, 'llama', (r) => reports.push(r), new AbortController().signal);
    expect(reports).toEqual([{ completedBytes: 0, totalBytes: 10 }]);
    expect(calls.at(-1)?.[2]).toBe('llama');
  });
});
