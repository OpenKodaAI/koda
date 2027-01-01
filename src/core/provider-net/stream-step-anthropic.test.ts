import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  defaultRoutes,
  startFakeProviderServer,
  type FakeProviderServer,
} from '../../../test/fake-provider-http';
import type { ModelTarget } from './ports';
import { createStepStream, type StepStreamPart } from './stream-step';
import { KEYED, PROFILE, connection, testNet } from './testing';

/**
 * The native step against the fake server's streamed Anthropic Messages API (L07 AC 25 on the
 * wire): `@ai-sdk/anthropic` parses the SSE reply, and BP1's `cache_control` with TTL `1h` (set by
 * X's placement when the profile lists it) reaches the request body as Anthropic reads it.
 */

let server: FakeProviderServer;
beforeAll(async () => {
  server = await startFakeProviderServer([...defaultRoutes]);
});
afterAll(() => server.close());

describe('native step over a streamed Anthropic reply (fake server)', () => {
  it('L07 AC 25: BP1 with TTL 1h is on the wire, at most 4 breakpoints, and the stream completes', async () => {
    const t = testNet(server.url);
    const conn = connection('anthropic');
    const target: ModelTarget = {
      modelId: `${conn.id ?? ''}:claude-fake-1`,
      slug: 'claude-fake-1',
      profile: {
        ...PROFILE,
        slug: 'claude-fake-1',
        promptCaching: 'explicit',
        cacheTtls: ['5m', '1h'],
      },
      connection: conn,
      credential: KEYED,
      source: 'api',
    };
    const stream = createStepStream({
      languageModel: (x) => t.net.languageModel(x),
      targets: { target: () => target },
      effort: { resolve: (saved) => ({ effective: saved, adjusted: false }), native: () => null },
      usage: { record: (event) => (t.recorded.push(event), { usageEventId: 'use_1' }) },
      clock: t.clock,
      redactor: t.redactor,
    });
    const bp = (ttl: '5m' | '1h') => ({ anthropic: { cacheControl: { type: 'ephemeral', ttl } } });
    const before = server.requests.length;
    const parts: StepStreamPart[] = [];
    for await (const part of stream({
      modelId: target.modelId,
      purpose: 'chat',
      idempotencyKey: 'run_1:stp_1:0:claude-fake-1:0',
      messages: [
        { role: 'system', content: 'You are Rune.', providerOptions: bp('1h') },
        { role: 'user', content: [{ type: 'text', text: 'hello' }], providerOptions: bp('5m') },
      ],
      tools: [],
      signal: new AbortController().signal,
    }))
      parts.push(part);
    const text = parts
      .filter((p) => p.type === 'text-delta')
      .map((p) => p.text)
      .join('');
    expect(text).toBe('ok');
    expect(parts.at(-1)).toMatchObject({ type: 'finish', finishReason: 'stop' });
    const request = server.requests.slice(before).find((r) => r.path.endsWith('/messages'));
    const body = JSON.parse(request?.body ?? '{}') as { stream?: boolean; system?: unknown };
    expect(body.stream).toBe(true);
    expect(JSON.stringify(body.system)).toContain('"ttl":"1h"');
    expect((request?.body.match(/"cache_control"/g) ?? []).length).toBeLessThanOrEqual(4);
    expect(t.recorded[0]).toMatchObject({ status: 'ok', usage: { inputTokens: 5 } });
  });
});
