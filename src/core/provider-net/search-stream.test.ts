import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import {
  defaultRoutes,
  startFakeProviderServer,
  type FakeProviderServer,
  type FakeReply,
} from '../../../test/fake-provider-http';
import { anthropicSearchReply, searchFrames } from '../../../test/fixtures/anthropic-search';
import type { ModelMessage } from 'ai';
import type { ModelTarget } from './ports';
import { createStepStream, type StepStreamInput, type StepStreamPart } from './stream-step';
import { KEYED, PROFILE, connection, testNet } from './testing';
import type { NativeSearch, SearchReceipt } from './native-search';

let server: FakeProviderServer;
beforeAll(async () => {
  server = await startFakeProviderServer([...defaultRoutes]);
});
afterAll(() => server.close());

const { slug, id, site, receipt, start, end, delta, input, output, reply } = searchFrames;
type Frame = Record<string, unknown>;

function setup(
  options: { supported?: boolean; allow?: boolean; adapter?: boolean; custom?: boolean } = {},
) {
  const t = testNet(server.url);
  const conn = connection('anthropic', options.custom ? { kind: 'custom' } : {});
  const target: ModelTarget = {
    modelId: (conn.id ?? '') + ':' + slug,
    slug,
    connection: conn,
    credential: KEYED,
    source: 'api',
    profile: { ...PROFILE, tools: true, slug, webSearch: options.supported ?? true },
  };
  const controller = new AbortController();
  const receipts: SearchReceipt[] = [];
  const enabled = vi.fn(() => options.allow ?? true);
  const search: NativeSearch = {
    enabled,
    remaining: () => 16,
    completed: async (value) => {
      receipts.push(value);
    },
    allowHistory: () => true,
  };
  const stream = createStepStream({
    languageModel: (x) => t.net.languageModel(x),
    targets: { target: () => target },
    effort: { resolve: (saved) => ({ effective: saved, adjusted: false }), native: () => null },
    usage: {
      record: (event) => (t.recorded.push(event), { usageEventId: 'use_' + t.recorded.length }),
    },
    clock: t.clock,
    redactor: t.redactor,
    ...(options.adapter === false ? {} : { search: () => search }),
  });
  const attribution = {
    agentId: 'agt_01JZ0000000000000000000001',
    sessionId: 'ses_01JZ0000000000000000000001',
    runId: 'run_01JZ0000000000000000000001',
    stepId: 'stp_01JZ0000000000000000000001',
  } as const;
  const request: StepStreamInput = {
    modelId: target.modelId,
    purpose: 'chat',
    attribution,
    idempotencyKey: 'search:0',
    messages: [{ role: 'user', content: 'Find a paper.' }],
    tools: [
      { name: 'web_search', description: 'Search', inputSchema: { type: 'object' } },
      { name: 'other', description: 'Other', inputSchema: { type: 'object' } },
    ],
    signal: controller.signal,
  };
  const outputs: StepStreamPart[] = [];
  async function call(response: FakeReply, patch: Partial<StepStreamInput> = {}) {
    server.script('POST', '/v1/messages', response);
    for await (const part of stream({ ...request, ...patch })) outputs.push(part);
    return JSON.parse(server.requests.at(-1)?.body ?? '{}') as {
      tools?: Frame[];
      messages?: ModelMessage[];
    };
  }
  return { call, outputs, controller, receipts, enabled, recorded: t.recorded, request, search };
}

describe('L08 §5.10 provider-executed search over the real SDK stream', () => {
  it('preflights the native tool, consumes a matched result before text, preserves citation and charges the measured count once', async () => {
    const t = setup();
    const body = await t.call(anthropicSearchReply());
    expect(body.tools).toContainEqual(
      expect.objectContaining({ type: 'web_search_20250305', name: 'web_search', max_uses: 16 }),
    );
    expect(t.enabled).toHaveBeenCalledTimes(1);
    expect(t.receipts).toMatchObject([
      { callId: id, query: 'tides', results: [{ url: site, title: 'Paper' }] },
    ]);
    expect(t.outputs.filter((p) => p.type === 'tool-call')).toEqual([]);
    expect(t.outputs.at(-1)).toMatchObject({ type: 'finish', finishReason: 'stop' });
    expect(
      t.outputs
        .filter((p) => p.type === 'text-delta')
        .map((p) => p.text)
        .join(''),
    ).toContain(site);
    expect(t.recorded).toMatchObject([
      { status: 'ok', usage: { inputTokens: 37 }, toolFees: { web_search: 1 } },
    ]);
    expect(JSON.stringify([t.outputs, t.receipts, t.recorded])).not.toContain('opaque-');
  });
  it.each([{ supported: false }, { adapter: false }, { allow: false }, { custom: true }])(
    'hides search and leaves ordinary tools available for %o',
    async (options) => {
      const t = setup(options);
      const body = await t.call(reply([], null));
      expect(body.tools?.map((tool) => tool['name'])).toEqual(['other']);
      expect(t.receipts).toEqual([]);
      expect(t.recorded[0]?.toolFees).toBeUndefined();
    },
  );
  it.each([
    ['missing query', [...input({}), ...output()]],
    ['empty query', [...input({ query: '' }), ...output()]],
    ['foreign result', [...input(), ...output('wrong')]],
    ['orphan result', output()],
    [
      'private origin',
      [...input(), ...output(id, [{ ...receipt, url: 'http://127.0.0.1/report' }])],
    ],
    [
      'metadata origin',
      [...input(), ...output(id, [{ ...receipt, url: 'https://metadata.google.internal/' }])],
    ],
    ['wrong tool', [...input(undefined, 'server_tool_use', 'web_fetch'), ...output()]],
    ['ordinary search', input(undefined, 'tool_use')],
    ['missing result', input()],
    ['extra call', [...input(), ...input(), ...output()]],
    ['malformed result', [...input(), ...output(id, [{ ...receipt, url: 'javascript:void(0)' }])]],
  ] as const)('rejects %s before exposing facts', async (_label, blocks) => {
    const t = setup();
    await expect(t.call(reply([...blocks]))).rejects.toMatchObject({
      code: 'provider.bad_response',
    });
    expect(t.receipts).toEqual([]);
    expect(t.outputs.filter((p) => p.type === 'tool-call')).toEqual([]);
  });
  it('ignores duplicate result delivery, never estimates a request fee from tool names', async () => {
    const t = setup();
    await t.call(reply([...input(), ...output(), ...output()], null));
    expect(t.receipts).toHaveLength(1);
    expect(t.recorded[0]?.toolFees).toBeUndefined();
  });
  it('refuses a provider search when the profile did not offer it', async () => {
    const t = setup({ supported: false });
    await expect(t.call(reply([...input(), ...output()]))).rejects.toMatchObject({
      code: 'provider.bad_response',
    });
    expect(t.receipts).toEqual([]);
  });
});

it('L08 §5.10: only a verified, enveloped result returns as context, with neither an invented client call nor raw vendor content', async () => {
  const t = setup();
  const result = '<untrusted_content id="abc" source="web_search">Result facts</untrusted_content>';
  const messages: ModelMessage[] = [
    { role: 'user', content: 'lookup' },
    {
      role: 'assistant',
      content: [
        {
          type: 'tool-call',
          toolCallId: id,
          toolName: 'web_search',
          input: { query: 'unredacted private query' },
        },
        { type: 'text', text: 'Recorded.' },
      ],
    },
    {
      role: 'tool',
      content: [
        {
          type: 'tool-result',
          toolCallId: id,
          toolName: 'web_search',
          output: { type: 'text', value: result },
        },
      ],
    },
    { role: 'user', content: 'follow-up' },
  ];
  const body = await t.call(reply([], null), { messages });
  expect(JSON.stringify(body.messages)).toContain('Result facts');
  expect(JSON.stringify(body.messages)).not.toContain('unredacted private query');
  expect(JSON.stringify(body.messages)).not.toContain(id);
  const unsupported = setup({ supported: false });
  const ordinary = await unsupported.call(reply([], null), { messages });
  expect(JSON.stringify(ordinary.messages)).not.toContain('Result facts');
  t.search.allowHistory = () => false;
  const fallback = await t.call(reply([], null), { messages, idempotencyKey: 'other:1' });
  expect(JSON.stringify(fallback.messages)).not.toContain('Result facts');
  expect(JSON.stringify(fallback.messages)).toContain('Recorded.');
});
it('L08 §5.10: reporting mixed calls emits only the client tool to the driver', async () => {
  const t = setup();
  const ordinary = [
    start(3, { type: 'tool_use', id: 'toolu_normal', name: 'other', input: {} }),
    delta(3, { type: 'input_json_delta', partial_json: '{}' }),
    end(3),
  ];
  await t.call(reply([...input(), ...output(), ...ordinary]));
  expect(t.outputs.filter((p) => p.type === 'tool-call')).toEqual([
    { type: 'tool-call', toolCallId: 'toolu_normal', toolName: 'other', input: {} },
  ]);
  expect(t.receipts).toHaveLength(1);
});
it('L08 §5.10: retry creates fresh admission and accounts each attempt, including omitted request counts', async () => {
  const t = setup();
  await t.call(reply([...input(), ...output()], 2));
  await t.call(reply([...input(), ...output()], null), { idempotencyKey: 'search:1' });
  expect(t.enabled).toHaveBeenCalledTimes(2);
  expect(t.recorded).toHaveLength(2);
  expect(t.recorded[0]?.toolFees).toEqual({ web_search: 2 });
  expect(t.recorded[1]?.toolFees).toBeUndefined();
});
it('L08 §5.10: cancellation during receipt prevents subsequent answer text', async () => {
  const t = setup();
  t.search.completed = async () => {
    t.controller.abort();
  };
  await expect(t.call(reply([...input(), ...output()]))).rejects.toMatchObject({
    code: 'rpc.cancelled',
  });
  expect(t.outputs.some((p) => p.type === 'text-delta')).toBe(false);
  expect(t.recorded).toMatchObject([{ status: 'aborted' }]);
});
it('L08 §5.10: mismatched second delivery cannot alter a settled call', async () => {
  const t = setup();
  const extra = output(id, [{ ...receipt, title: 'different' }]);
  await expect(t.call(reply([...input(), ...output(), ...extra]))).rejects.toMatchObject({
    code: 'provider.bad_response',
  });
  expect(t.receipts).toHaveLength(1);
});
it('L07 §5.9: server search preserves BP1 on the assembled prefix and client tool options', async () => {
  const t = setup();
  const options = { anthropic: { cacheControl: { type: 'ephemeral', ttl: '1h' } } };
  const body = await t.call(reply([], null), {
    messages: [
      { role: 'system', content: 'Stable', providerOptions: options },
      ...t.request.messages,
    ],
    tools: [{ ...t.request.tools[1]!, providerOptions: options }, t.request.tools[0]!],
  });
  expect(body.tools?.[0]).toMatchObject({
    name: 'other',
    cache_control: { type: 'ephemeral', ttl: '1h' },
  });
  expect(body.tools?.[1]).toMatchObject({ name: 'web_search' });
  expect(body).toMatchObject({
    system: [{ text: 'Stable', cache_control: { type: 'ephemeral', ttl: '1h' } }],
  });
});
