import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  startFakeProviderServer,
  type FakeProviderServer,
  type FakeReply,
} from '../../../test/fake-provider-http';
import type { NetConnection, NetCredential, ProbeResult } from './ports';
import { CANARY_KEY, KEYED, PROFILE, connection, testNet, until } from './testing';

let server: FakeProviderServer;
beforeEach(async () => {
  server = await startFakeProviderServer();
});
afterEach(async () => {
  await server.close();
});

interface Shape {
  name: string;
  connection: () => NetConnection;
  credential: NetCredential | null;
  /** The first request the probe sends. */
  method: string;
  path: string;
  models: number;
}

const SHAPES: Shape[] = [
  {
    name: 'anthropic',
    connection: () => connection('anthropic'),
    credential: KEYED,
    method: 'GET',
    path: '/v1/models',
    models: 1,
  },
  {
    name: 'openai',
    connection: () => connection('openai'),
    credential: KEYED,
    method: 'GET',
    path: '/v1/models',
    models: 2,
  },
  {
    name: 'google',
    connection: () => connection('google'),
    credential: KEYED,
    method: 'GET',
    path: '/v1beta/models',
    models: 2,
  },
  {
    name: 'xai',
    connection: () => connection('xai'),
    credential: KEYED,
    method: 'GET',
    path: '/v1/models',
    models: 2,
  },
  {
    name: 'mistral',
    connection: () => connection('mistral'),
    credential: KEYED,
    method: 'GET',
    path: '/v1/models',
    models: 2,
  },
  {
    name: 'deepseek',
    connection: () => connection('deepseek'),
    credential: KEYED,
    method: 'GET',
    path: '/models',
    models: 2,
  },
  {
    name: 'openrouter',
    connection: () => connection('openrouter'),
    credential: KEYED,
    method: 'GET',
    path: '/api/v1/key',
    models: 1,
  },
  {
    name: 'ollama',
    connection: () => connection('ollama'),
    credential: null,
    method: 'GET',
    path: '/api/version',
    models: 1,
  },
  {
    name: 'custom',
    connection: () => connection('custom', { baseUrl: `${server.url}/v1` }),
    credential: KEYED,
    method: 'GET',
    path: '/v1/models',
    models: 2,
  },
];

async function probeWith(shape: Shape, reply: FakeReply | null): Promise<ProbeResult> {
  const { net, clock } = testNet(server.url);
  if (reply) server.script(shape.method, shape.path, reply);
  const pending = net.probe({
    connection: shape.connection(),
    credential: shape.credential,
    timeoutMs: 20_000,
  });
  if (reply && 'hang' in reply) {
    await until(() => server.requests.length > 0);
    clock.advance(20_000);
  }
  return pending;
}

function errorOf(result: ProbeResult) {
  if (result.ok) throw new Error('expected a failure');
  return result.error;
}

describe('connection test per brand shape (L04 §5.5) against the fake server', () => {
  it.each(SHAPES)('L28 AC 19: $name answers 200 with its model count', async (shape) => {
    const result = await probeWith(shape, null);
    expect(result).toMatchObject({ ok: true, models: shape.models });
    expect(result.ok && result.latencyMs).toEqual(expect.any(Number));
    // OpenRouter's probe is `/key` (R100): its answer feeds the `credits` window.
    if (shape.name === 'openrouter') {
      expect(result).toMatchObject({ openRouterKey: { usageUsd: 0, limitUsd: null } });
    } else {
      expect(result).not.toHaveProperty('openRouterKey');
    }
    const first = server.requests[0];
    expect(first?.method).toBe(shape.method);
    expect(first?.path.split('?')[0]).toBe(shape.path);
  });

  it.each(SHAPES)('L28 AC 19: $name maps 401 to provider.auth_failed', async (shape) => {
    const result = await probeWith(shape, { status: 401, json: { error: { message: 'bad key' } } });
    expect(errorOf(result).code).toBe('provider.auth_failed');
  });

  it.each(SHAPES)(
    'L28 AC 19: $name maps 429 with retry-after to provider.rate_limited',
    async (shape) => {
      const result = await probeWith(shape, {
        status: 429,
        headers: { 'retry-after': '7' },
        json: { error: { message: 'slow down' } },
      });
      expect(errorOf(result).code).toBe('provider.rate_limited');
    },
  );

  it.each(SHAPES)('L28 AC 19: $name maps 503 to provider.overloaded', async (shape) => {
    const result = await probeWith(shape, { status: 503, text: 'upstream down' });
    expect(errorOf(result).code).toBe('provider.overloaded');
  });

  it.each(SHAPES)('L28 AC 19: $name maps a hang to provider.timeout', async (shape) => {
    const result = await probeWith(shape, { hang: true });
    expect(errorOf(result).code).toBe('provider.timeout');
  });

  it('sends each brand its own auth header, and the key only there', async () => {
    for (const shape of SHAPES.filter((s) => s.credential)) {
      await probeWith(shape, null);
    }
    const auth = server.requests.map((r) => ({
      path: r.path.split('?')[0],
      bearer: r.headers['authorization'],
      xApiKey: r.headers['x-api-key'],
      goog: r.headers['x-goog-api-key'],
    }));
    expect(auth).toContainEqual({
      path: '/v1/models',
      bearer: undefined,
      xApiKey: CANARY_KEY,
      goog: undefined,
    });
    expect(auth).toContainEqual({
      path: '/v1beta/models',
      bearer: undefined,
      xApiKey: undefined,
      goog: CANARY_KEY,
    });
    expect(auth).toContainEqual({
      path: '/api/v1/key',
      bearer: `Bearer ${CANARY_KEY}`,
      xApiKey: undefined,
      goog: undefined,
    });
    for (const r of server.requests) {
      expect(r.path).not.toContain(CANARY_KEY);
      expect(r.body).not.toContain(CANARY_KEY);
    }
  });
});

describe('model listings (L04 §5.4 step 1, §5.7)', () => {
  it('reads every brand shape into ListedModel', async () => {
    const { net } = testNet(server.url);
    expect(await net.listModels(connection('anthropic'), KEYED)).toEqual([
      { slug: 'claude-fake-1', name: 'Claude Fake', kind: 'chat' },
    ]);
    expect(await net.listModels(connection('google'), KEYED)).toEqual([
      expect.objectContaining({ slug: 'gemini-fake', contextWindow: 1_048_576, kind: 'chat' }),
      expect.objectContaining({ slug: 'embedding-fake', kind: 'embedding' }),
    ]);
    expect(await net.listModels(connection('openrouter'), null)).toEqual([
      expect.objectContaining({
        slug: 'fake/model',
        contextWindow: 128_000,
        tools: true,
        thinking: true,
      }),
    ]);
    expect(await net.listModels(connection('ollama'), null)).toEqual([
      expect.objectContaining({
        slug: 'fake-model:latest',
        contextWindow: 131_072,
        tools: true,
        thinking: true,
        vision: false,
        kind: 'chat',
      }),
    ]);
  });

  it('Ollama details: at most 4 /api/show at once, all inside the listing deadline', async () => {
    const { net, clock } = testNet(server.url);
    const names = Array.from({ length: 40 }, (_, i) => `m${i}:latest`);
    server.script('GET', '/api/tags', {
      status: 200,
      text: JSON.stringify({ models: names.map((name) => ({ name })) }),
    });
    server.script('POST', '/api/show', ...names.map(() => ({ hang: true as const })));
    let done: unknown;
    const listing = net.listModels(connection('ollama'), null).then((m) => (done = m));
    await until(() => server.inFlight() === 4);
    clock.advance(5_000);
    expect(server.inFlight()).toBe(4);
    expect(done).toBeUndefined();
    clock.advance(10_000);
    const models = await listing;
    expect(models).toHaveLength(40);
    expect(models[0]).toEqual({ slug: 'm0:latest', kind: 'chat' });
    expect(server.requests.filter((r) => r.path === '/api/show').length).toBe(4);
  });

  it('reads LM Studio /api/v0/models at the origin of a local custom connection', async () => {
    const { net } = testNet(server.url);
    const lm = connection('custom', { baseUrl: `${server.url}/v1`, kind: 'local' });
    expect(await net.listModels(lm, null)).toEqual([
      expect.objectContaining({
        slug: 'fake-model',
        loaded: true,
        contextWindow: 8_192,
        vision: false,
      }),
      expect.objectContaining({ slug: 'fake-vlm', loaded: false, vision: true }),
    ]);
    expect(server.requests[0]?.path).toBe('/api/v0/models');
  });

  it('L04 §2.6: reads only the explicit server search capability on first-party listings', async () => {
    const { net } = testNet(server.url);
    const model = (id: string, supported: unknown) => ({
      id,
      capabilities: { server_tools: { web_search: { supported } } },
    });
    server.script('GET', '/v1/models', {
      status: 200,
      json: { data: [model('a', true), model('b', false), model('c', 'true'), { id: 'unknown' }] },
    });
    expect((await net.listModels(connection('anthropic'), KEYED)).map((m) => m.webSearch)).toEqual([
      true,
      false,
      undefined,
      undefined,
    ]);
  });

  it('L04 §5.4: reads the levels and the limits that Anthropic states for each model', async () => {
    const { net } = testNet(server.url);
    const effort = (levels: string[], supported = true) => ({
      supported,
      ...Object.fromEntries(
        ['low', 'medium', 'high', 'xhigh', 'max'].map((level) => [
          level,
          { supported: levels.includes(level) },
        ]),
      ),
    });
    const model = (id: string, stated: unknown, more: object = {}) => ({
      ...{ id, ...more },
      capabilities: { server_tools: 'later', effort: stated },
    });
    server.script('GET', '/v1/models', {
      status: 200,
      json: {
        data: [
          model('a', effort(['low', 'medium', 'high', 'xhigh', 'max']), {
            max_input_tokens: 1_000_000,
            max_tokens: 128_000,
          }),
          model('b', { ...effort(['low', 'high', 'max']), xhigh: null }, { max_tokens: 0 }),
          model('c', effort([], false), { max_input_tokens: null }),
          model('d', 'yes'),
          { id: 'e' },
        ],
      },
    });
    const models = await net.listModels(connection('anthropic'), KEYED);
    const listed = (slug: string, more: object = {}) => ({ slug, kind: 'chat', ...more });
    expect(models).toEqual([
      listed('a', {
        efforts: ['low', 'medium', 'high', 'xhigh', 'max'],
        contextWindow: 1_000_000,
        maxOutput: 128_000,
      }),
      listed('b', { efforts: ['low', 'high', 'max'] }),
      listed('c', { efforts: [] }),
      listed('d'),
      listed('e'),
    ]);
  });

  it('pages Anthropic by after_id and stops at has_more = false', async () => {
    const { net } = testNet(server.url);
    const model = (id: string) => ({
      type: 'model',
      id,
      display_name: id,
      created_at: '2026-01-01T00:00:00Z',
    });
    server.script(
      'GET',
      '/v1/models',
      { status: 200, json: { data: [model('a')], has_more: true, last_id: 'a' } },
      { status: 200, json: { data: [model('b')], has_more: false, last_id: 'b' } },
    );
    const models = await net.listModels(connection('anthropic'), KEYED);
    expect(models.map((m) => m.slug)).toEqual(['a', 'b']);
    expect(server.requests[1]?.path).toContain('after_id=a');
  });

  it('caps a listing at 2,000 models', async () => {
    const { net } = testNet(server.url);
    const data = Array.from({ length: 2_500 }, (_, i) => ({ id: `m${i}` }));
    server.script('GET', '/v1/models', { status: 200, json: { data } });
    expect(await net.listModels(connection('openai'), KEYED)).toHaveLength(2_000);
  });

  it('fails provider.bad_response for a body that does not match its schema', async () => {
    const { net } = testNet(server.url);
    server.script('GET', '/v1/models', { status: 200, json: { data: [{ id: 42 }] } });
    await expect(net.listModels(connection('openai'), KEYED)).rejects.toMatchObject({
      code: 'provider.bad_response',
    });
  });

  it('tests a custom endpoint without /models with one 1-token generation (§5.5)', async () => {
    const { net, recorded } = testNet(server.url);
    server.script('GET', '/v1/models', { status: 404, json: { error: { message: 'no route' } } });
    const custom = connection('custom', { baseUrl: `${server.url}/v1` });
    const result = await net.probe({
      connection: custom,
      credential: KEYED,
      timeoutMs: 20_000,
      oneTokenModel: {
        modelId: 'prv_01JZ0000000000000000000001:fake-model',
        slug: 'fake-model',
        profile: PROFILE,
        connection: custom,
        credential: KEYED,
        source: 'api',
      },
    });
    expect(result).toMatchObject({ ok: true, models: 0 });
    expect(recorded).toHaveLength(1);
    expect(recorded[0]).toMatchObject({ purpose: 'connection-test', status: 'ok', calls: 1 });
    const call = server.requests.find((r) => r.path.endsWith('/chat/completions'));
    expect(JSON.parse(call?.body ?? '{}')).toMatchObject({ model: 'fake-model', max_tokens: 1 });
  });

  it('the 1-token test honours the test timeout (providers.testTimeoutSeconds), not 90 s', async () => {
    const { net, recorded, clock } = testNet(server.url);
    server.script('GET', '/v1/models', { status: 404, json: { error: { message: 'no route' } } });
    server.script('POST', '/v1/chat/completions', { hang: true });
    const custom = connection('custom', { baseUrl: `${server.url}/v1` });
    const pending = net.probe({
      connection: custom,
      credential: KEYED,
      timeoutMs: 5_000,
      oneTokenModel: {
        modelId: 'prv_01JZ0000000000000000000001:fake-model',
        slug: 'fake-model',
        profile: PROFILE,
        connection: custom,
        credential: KEYED,
        source: 'api',
      },
    });
    await until(() => server.requests.some((r) => r.path.endsWith('/chat/completions')));
    clock.advance(5_000);
    const result = await pending;
    expect(result.ok ? 'ok' : result.error.code).toBe('provider.timeout');
    expect(recorded).toHaveLength(1);
    expect(recorded[0]).toMatchObject({
      purpose: 'connection-test',
      errorCode: 'provider.timeout',
    });
  });
});
