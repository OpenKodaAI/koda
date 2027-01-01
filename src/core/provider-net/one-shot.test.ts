import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { FakeLanguageModel } from '../../../test/fake-model';
import type { EffortLevel } from '@koda/contracts/entities/model';
import { startFakeProviderServer, type FakeProviderServer } from '../../../test/fake-provider-http';
import type { ModelTarget, NetConnection, OneShotInput, ProviderOptionsFragment } from './ports';
import { CANARY_KEY, KEYED, PROFILE, connection, testNet } from './testing';

let server: FakeProviderServer;
beforeEach(async () => {
  server = await startFakeProviderServer();
});
afterEach(async () => {
  await server.close();
});

function targetOf(
  conn: NetConnection,
  slug = 'fake-model',
  efforts: EffortLevel[] = [],
): ModelTarget {
  return {
    modelId: `${conn.id ?? 'draft'}:${slug}`,
    slug,
    profile: { ...PROFILE, slug, efforts, defaultEffort: efforts[0] ?? null },
    connection: conn,
    credential: conn.brand === 'ollama' ? null : KEYED,
    source: conn.kind === 'local' ? 'local' : 'api',
  };
}

function netFor(target: ModelTarget, fragment: ProviderOptionsFragment | null = null) {
  return testNet(server.url, {
    targets: { target: () => target },
    effort: {
      resolve: (saved) => ({ effective: saved, adjusted: false }),
      native: () => fragment,
    },
  });
}

const ASK: OneShotInput = {
  modelId: 'ignored',
  purpose: 'title',
  prompt: 'Name this conversation',
  maxOutputTokens: 16,
};

function lastModelCall() {
  const call = [...server.requests].reverse().find((r) => r.method === 'POST');
  return JSON.parse(call?.body ?? '{}') as Record<string, unknown>;
}

describe('oneShot (L21 §5.1, §5.2)', () => {
  it('L21 AC 2: a call without purpose does not type-check', () => {
    const { net } = testNet(server.url);
    const withoutPurpose = { modelId: 'x', prompt: 'p', maxOutputTokens: 1 };
    // @ts-expect-error `purpose` is required: no model call without a ledger purpose.
    const call = () => net.oneShot(withoutPurpose);
    expect(call).toBeTypeOf('function');
  });

  it('writes exactly one ledger row with the AI SDK usage mapped', async () => {
    const target = targetOf(connection('anthropic'));
    const { net, recorded, clock } = netFor(target);
    clock.advance(5);
    const result = await net.oneShot({ ...ASK, attribution: { agentId: 'agt_1' } });
    expect(result.text).toBe('ok');
    expect(recorded).toHaveLength(1);
    expect(recorded[0]).toMatchObject({
      purpose: 'title',
      runtime: 'native',
      source: 'api',
      providerId: target.connection.id,
      credentialId: KEYED.id,
      providerBrand: 'anthropic',
      modelId: target.modelId,
      modelSlug: 'fake-model',
      modelLabel: 'Fake Model',
      attribution: { agentId: 'agt_1' },
      calls: 1,
      status: 'ok',
      usage: {
        inputTokens: 5,
        cacheReadTokens: 0,
        cacheWrite5mTokens: 0,
        cacheWrite1hTokens: 0,
        outputTokens: 1,
        reasoningTokens: 0,
      },
    });
    expect(recorded[0]?.idempotencyKey).toMatch(/^title:[0-9A-Z]{26}:0:1:fake-model:0$/);
    expect(recorded[0]?.providerCostMicro).toBeUndefined();
  });

  it('L21 AC 5: OpenRouter usage.cost becomes providerCostMicro (cost_source = provider)', async () => {
    const target = targetOf(connection('openrouter'), 'fake/model');
    const { net, recorded } = netFor(target);
    await net.oneShot(ASK);
    expect(recorded).toHaveLength(1);
    expect(recorded[0]?.providerCostMicro).toBe(123);
    // `compatibility: 'strict'` asks OpenRouter for the usage block.
    expect(lastModelCall()).toMatchObject({ usage: { include: true } });
  });

  it('splits Anthropic cache writes by TTL from the provider metadata', async () => {
    const target = targetOf(connection('anthropic'));
    const { net, recorded } = netFor(target);
    server.script('POST', '/v1/messages', {
      status: 200,
      json: {
        id: 'msg_1',
        type: 'message',
        role: 'assistant',
        model: 'fake-model',
        content: [{ type: 'text', text: 'ok' }],
        stop_reason: 'end_turn',
        stop_sequence: null,
        usage: {
          input_tokens: 10,
          output_tokens: 2,
          cache_read_input_tokens: 100,
          cache_creation_input_tokens: 50,
          cache_creation: { ephemeral_5m_input_tokens: 20, ephemeral_1h_input_tokens: 30 },
        },
      },
    });
    await net.oneShot(ASK);
    expect(recorded[0]?.usage).toMatchObject({
      inputTokens: 10,
      cacheReadTokens: 100,
      cacheWrite5mTokens: 20,
      cacheWrite1hTokens: 30,
    });
  });

  it('adv-m3 r2 #2: a malformed HTTP 200 response has unknown usage', async () => {
    const { net, recorded } = netFor(targetOf(connection('openai')));
    server.script('POST', '/v1/responses', { status: 200, json: { output: 'invalid' } });
    await expect(net.oneShot(ASK)).rejects.toMatchObject({ code: 'provider.bad_response' });
    expect(recorded).toHaveLength(1);
    expect(recorded[0]).toMatchObject({ status: 'error', usage: null });
  });

  it('adv-m3 r2 N13: a ledger failure preserves the one-shot provider error', async () => {
    let writes = 0;
    const { net } = testNet(server.url, {
      targets: { target: () => targetOf(connection('openai')) },
      usage: {
        record() {
          writes += 1;
          throw new Error('ledger unavailable');
        },
      },
    });
    server.script('POST', '/v1/responses', {
      status: 401,
      json: { error: { message: 'unauthorized' } },
    });
    await expect(net.oneShot(ASK)).rejects.toMatchObject({ code: 'provider.auth_failed' });
    expect(writes).toBe(2);
  });

  it('records one error row and throws the mapped, redacted error (canary)', async () => {
    const target = targetOf(connection('openai'));
    const { net, recorded } = netFor(target);
    server.script('POST', '/v1/responses', {
      status: 401,
      json: { error: { message: `Incorrect API key provided: ${CANARY_KEY}` } },
    });
    const error = await net.oneShot(ASK).catch((e: unknown) => e);
    expect(error).toMatchObject({ code: 'provider.auth_failed' });
    expect(JSON.stringify(error)).not.toContain(CANARY_KEY);
    expect(String((error as Error).message)).not.toContain(CANARY_KEY);
    expect(String((error as { detail?: string }).detail)).not.toContain(CANARY_KEY);
    expect(recorded).toHaveLength(1);
    expect(recorded[0]).toMatchObject({
      status: 'error',
      errorCode: 'provider.auth_failed',
      usage: {},
    });
    expect(JSON.stringify(recorded)).not.toContain(CANARY_KEY);
  });

  it('records an aborted row with no usage when the caller aborts: estimated, never a computed 0 (adv-m3 renderer #2)', async () => {
    const target = targetOf(connection('openai'));
    const { net, recorded } = netFor(target);
    server.script('POST', '/v1/responses', { hang: true });
    const abort = new AbortController();
    const pending = net.oneShot({ ...ASK, signal: abort.signal });
    abort.abort();
    await expect(pending).rejects.toMatchObject({ code: 'rpc.cancelled' });
    expect(recorded).toEqual([expect.objectContaining({ status: 'aborted', usage: null })]);
  });

  it('keeps the key in the auth header only: never in the body, URL, ledger or result', async () => {
    for (const brand of [
      'anthropic',
      'openai',
      'google',
      'xai',
      'mistral',
      'deepseek',
      'openrouter',
    ] as const) {
      const { net, recorded } = netFor(targetOf(connection(brand)));
      const result = await net.oneShot(ASK);
      expect(JSON.stringify(result)).not.toContain(CANARY_KEY);
      expect(JSON.stringify(recorded)).not.toContain(CANARY_KEY);
    }
    const posts = server.requests.filter((r) => r.method === 'POST');
    expect(posts).toHaveLength(7);
    for (const r of posts) {
      expect(r.path).not.toContain(CANARY_KEY);
      expect(r.body).not.toContain(CANARY_KEY);
      expect(r.body).not.toContain('koda-provider-net-injects-the-key');
      const headers = Object.entries(r.headers).filter(([, v]) => String(v).includes(CANARY_KEY));
      expect(headers.map(([k]) => k)).toHaveLength(1);
      expect(['authorization', 'x-api-key', 'x-goog-api-key']).toContain(headers[0]?.[0]);
    }
  });
});

describe('L04 §7: SDK downloads from one-shot replies', () => {
  function fileReply(
    type: 'file' | 'reasoning-file',
    data: { type: 'url'; url: URL } | { type: 'data'; data: Uint8Array },
  ) {
    const fake = new FakeLanguageModel({
      turns: [{ stream: [{ text: 'Title' }], usage: { input: 5, output: 2 } }],
    });
    const generate = fake.doGenerate;
    fake.doGenerate = async (call) => {
      const result = await generate(call);
      return { ...result, content: [...result.content, { type, mediaType: 'image/png', data }] };
    };
    const target = targetOf(connection('fake'));
    return testNet(server.url, { targets: { target: () => target }, testModels: () => fake });
  }

  it.each(['file', 'reasoning-file'] as const)(
    'refuses a generated %s URL before global fetch and records one failed reply',
    async (type) => {
      const url = new URL('https://example.invalid/generated.png');
      const { net, recorded } = fileReply(type, { type: 'url', url });
      const download = vi
        .spyOn(globalThis, 'fetch')
        .mockRejectedValue(new Error('unexpected download'));
      try {
        const error: unknown = await net.oneShot(ASK).catch((cause: unknown) => cause);
        expect(download).not.toHaveBeenCalled();
        expect(error).toMatchObject({ code: 'provider.invalid_url' });
        expect(JSON.stringify([error, recorded])).not.toContain(url.hostname);
        expect(recorded).toEqual([
          expect.objectContaining({
            status: 'error',
            errorCode: 'provider.invalid_url',
            usage: null,
          }),
        ]);
      } finally {
        download.mockRestore();
        net.close();
      }
    },
  );

  it('keeps text and usage when the adapter returns inline bytes', async () => {
    const { net, recorded } = fileReply('file', { type: 'data', data: Uint8Array.of(1, 2, 3) });
    try {
      await expect(net.oneShot(ASK)).resolves.toMatchObject({ text: 'Title' });
      expect(recorded).toMatchObject([
        { status: 'ok', usage: { inputTokens: 5, outputTokens: 2 } },
      ]);
    } finally {
      net.close();
    }
  });
});

it('sends an in-memory OCR image to the selected vision connection once and attributes usage to that job', async () => {
  const target = targetOf(connection('anthropic'));
  const { net, recorded } = netFor(target);
  const bytes = Uint8Array.of(0x89, 0x50, 0x4e, 0x47, 13, 10, 26, 10);
  await net.oneShot({
    ...ASK,
    prompt: 'read',
    purpose: 'ocr',
    file: { bytes, mime: 'image/png' },
    attribution: { agentId: 'agt_1', stepId: 'kno_1' },
  });
  expect(recorded).toMatchObject([
    { purpose: 'ocr', attribution: { agentId: 'agt_1', stepId: 'kno_1' }, status: 'ok' },
  ]);
  expect(server.requests).toHaveLength(1);
  expect(lastModelCall()).toMatchObject({
    messages: [
      {
        role: 'user',
        content: [
          { type: 'text', text: 'read' },
          {
            type: 'image',
            source: {
              type: 'base64',
              media_type: 'image/png',
              data: Buffer.from(bytes).toString('base64'),
            },
          },
        ],
      },
    ],
  });
});
