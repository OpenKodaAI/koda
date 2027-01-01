import { generateText } from 'ai';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { EffortLevel } from '@koda/contracts/entities/model';
import { FakeLanguageModel } from '../../../test/fake-model';
import { startFakeProviderServer, type FakeProviderServer } from '../../../test/fake-provider-http';
import type { ModelTarget, NetConnection, ProviderOptionsFragment } from './ports';
import { KEYED, PROFILE, connection, testNet } from './testing';

let server: FakeProviderServer;
beforeEach(async () => {
  server = await startFakeProviderServer();
});
afterEach(async () => {
  await server.close();
});

function targetOf(conn: NetConnection, slug: string, efforts: EffortLevel[]): ModelTarget {
  return {
    modelId: `${conn.id ?? 'draft'}:${slug}`,
    slug,
    profile: { ...PROFILE, slug, efforts, defaultEffort: efforts[0] ?? null },
    connection: conn,
    credential: conn.brand === 'ollama' ? null : KEYED,
    source: conn.kind === 'local' ? 'local' : 'api',
  };
}

interface Row {
  family: string;
  conn: () => NetConnection;
  slug: string;
  level: EffortLevel;
  fragment: ProviderOptionsFragment;
  /** The exact native parameter in the request body (L04 §5.6). */
  body: Record<string, unknown>;
}

/**
 * L04 §5.6 native mapping, one row per family: the `providerOptions` fragment package A emits and
 * what the pinned SDK package puts on the wire for it (`m2-verify` item 2).
 */
const ROWS: Row[] = [
  {
    family: 'Anthropic, effort-capable',
    conn: () => connection('anthropic'),
    slug: 'claude-fake-5',
    level: 'high',
    fragment: { anthropic: { effort: 'high', thinking: { type: 'adaptive' } } },
    body: { output_config: { effort: 'high' }, thinking: { type: 'adaptive' } },
  },
  {
    family: 'Anthropic, effort-capable, none',
    conn: () => connection('anthropic'),
    slug: 'claude-fake-5',
    level: 'none',
    fragment: { anthropic: { thinking: { type: 'disabled' } } },
    body: { thinking: { type: 'disabled' } },
  },
  {
    family: 'Anthropic, budget-only',
    conn: () => connection('anthropic'),
    slug: 'claude-fake-4',
    level: 'low',
    fragment: { anthropic: { thinking: { type: 'enabled', budgetTokens: 4096 } } },
    body: { thinking: { type: 'enabled', budget_tokens: 4096 } },
  },
  {
    family: 'OpenAI reasoning',
    conn: () => connection('openai'),
    slug: 'o4-mini',
    level: 'high',
    fragment: { openai: { reasoningEffort: 'high' } },
    body: { reasoning: { effort: 'high' } },
  },
  {
    family: 'Google Gemini 3',
    conn: () => connection('google'),
    slug: 'gemini-3-pro-preview',
    level: 'low',
    fragment: { google: { thinkingConfig: { thinkingLevel: 'low' } } },
    body: { generationConfig: { thinkingConfig: { thinkingLevel: 'low' } } },
  },
  {
    family: 'Google Gemini 2.5',
    conn: () => connection('google'),
    slug: 'gemini-2.5-flash',
    level: 'low',
    fragment: { google: { thinkingConfig: { thinkingBudget: 2048 } } },
    body: { generationConfig: { thinkingConfig: { thinkingBudget: 2048 } } },
  },
  {
    family: 'xAI',
    conn: () => connection('xai'),
    slug: 'grok-fake',
    level: 'low',
    fragment: { xai: { reasoningEffort: 'low' } },
    body: { reasoning: { effort: 'low' } },
  },
  {
    family: 'DeepSeek',
    conn: () => connection('deepseek'),
    slug: 'deepseek-fake',
    level: 'high',
    fragment: { deepseek: { thinking: { type: 'enabled' } } },
    body: { thinking: { type: 'enabled' } },
  },
  {
    family: 'OpenRouter',
    conn: () => connection('openrouter'),
    slug: 'fake/model',
    level: 'medium',
    fragment: { openrouter: { reasoning: { effort: 'medium' } } },
    body: { reasoning: { effort: 'medium' } },
  },
  {
    family: 'Ollama',
    conn: () => connection('ollama'),
    slug: 'qwen3:8b',
    level: 'high',
    fragment: { ollama: { think: true } },
    body: { think: true },
  },
  {
    family: 'Custom endpoint',
    conn: () => connection('custom', { baseUrl: `${server.url}/v1` }),
    slug: 'fake-model',
    level: 'medium',
    fragment: { openaiCompatible: { reasoningEffort: 'medium' } },
    body: { reasoning_effort: 'medium' },
  },
];

describe('the AI SDK factory through the funnel (§3 D item 6)', () => {
  it.each(ROWS)(
    'L04 AC 9 (payload half): $family sends its exact native parameter',
    async (row) => {
      const target = targetOf(row.conn(), row.slug, [row.level]);
      const { net } = testNet(server.url, {
        targets: { target: () => target },
        effort: {
          resolve: (saved) => ({ effective: saved, adjusted: false }),
          native: () => row.fragment,
        },
      });
      await net.oneShot({
        modelId: target.modelId,
        purpose: 'title',
        prompt: 'hi',
        maxOutputTokens: 64,
        effort: row.level,
      });
      const post = server.requests.find((r) => r.method === 'POST');
      expect(post).toBeDefined();
      expect(JSON.parse(post?.body ?? '{}')).toMatchObject(row.body);
    },
  );

  it('sends nothing for a model without reasoning control (efforts = [])', async () => {
    const target = targetOf(connection('openai'), 'gpt-fake', []);
    const { net } = testNet(server.url, {
      targets: { target: () => target },
      effort: {
        resolve: () => {
          throw new Error('not called');
        },
        native: () => ({ openai: { reasoningEffort: 'high' } }),
      },
    });
    await net.oneShot({
      modelId: target.modelId,
      purpose: 'title',
      prompt: 'hi',
      maxOutputTokens: 8,
      effort: 'high',
    });
    const body = JSON.parse(
      server.requests.find((r) => r.method === 'POST')?.body ?? '{}',
    ) as Record<string, unknown>;
    expect(body['reasoning']).toBeUndefined();
  });

  it('L04 AC 9 (FakeLanguageModel half): records the providerOptions it was called with', async () => {
    const fake = new FakeLanguageModel({
      turns: [{ stream: [{ text: 'ok' }], usage: { input: 3, output: 1 } }],
    });
    const conn = connection('fake' as NetConnection['brand'], { kind: 'catalog' });
    const target = targetOf(conn, 'fake-model', ['low', 'high']);
    const { net, recorded } = testNet(server.url, {
      targets: { target: () => target },
      effort: {
        resolve: (saved) => ({ effective: saved, adjusted: false }),
        native: () => ({ fake: { effort: 'high' } }),
      },
      testModels: () => fake,
    });
    await net.oneShot({
      modelId: target.modelId,
      purpose: 'title',
      prompt: 'hi',
      maxOutputTokens: 8,
      effort: 'high',
    });
    expect(fake.calls[0]?.providerOptions).toEqual({ fake: { effort: 'high' } });
    expect(recorded[0]?.usage).toMatchObject({ inputTokens: 3, outputTokens: 1 });
    expect(server.requests).toHaveLength(0);
  });

  it('gives copilot and acp no native model', () => {
    const { net } = testNet(server.url);
    for (const brand of ['copilot', 'acp'] as const) {
      expect(() => net.languageModel(targetOf(connection(brand), 'x', []))).toThrow(
        expect.objectContaining({ code: 'provider.subscription_unsupported' }) as Error,
      );
    }
  });

  it('holds a limiter slot per call until the body is read', async () => {
    const target = targetOf(connection('openai', { maxInFlight: 1 }), 'gpt-fake', []);
    const { net } = testNet(server.url, { targets: { target: () => target } });
    const model = net.languageModel(target);
    const results = await Promise.all([
      generateText({ model, prompt: 'a', maxRetries: 0 }),
      generateText({ model, prompt: 'b', maxRetries: 0 }),
    ]);
    expect(results.map((r) => r.text)).toEqual(['ok', 'ok']);
  });
});
