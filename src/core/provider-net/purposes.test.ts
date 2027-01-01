import { afterEach, beforeEach, expect, it } from 'vitest';
import {
  USAGE_PURPOSES,
  UsagePurposeSchema,
  type UsageEventInput,
  type UsagePurpose,
} from '@koda/contracts/entities/usage';
import { FakeLanguageModel } from '../../../test/fake-model';
import { startFakeProviderServer, type FakeProviderServer } from '../../../test/fake-provider-http';
import { FakeClock } from '../kernel';
import type { ModelTarget, ProviderNet } from './ports';
import { createStepStream } from './stream-step';
import { KEYED, PROFILE, connection, testNet } from './testing';

/** Every purpose of the ledger through the wrapper that all model calls share (L21 §5.1). */

let server: FakeProviderServer;
beforeEach(async () => {
  server = await startFakeProviderServer();
});
afterEach(() => server.close());

function targetOf(kind: ModelTarget['profile']['kind'], slug: string): ModelTarget {
  const conn = connection('openai');
  const embedding = {
    dimensions: 2,
    recallFloor: 0.3,
    vectorOnlyFloor: 0.68,
    queryPrefix: '',
    documentPrefix: '',
  };
  return {
    modelId: `${conn.id}:${slug}`,
    slug,
    connection: conn,
    credential: KEYED,
    source: 'api',
    profile: { ...PROFILE, slug, kind, ...(kind === 'embedding' ? { embedding } : {}) },
  };
}

type Call = (purpose: UsagePurpose) => Promise<UsageEventInput[]>;

function netFor(target: ModelTarget) {
  return testNet(server.url, { targets: { target: () => target }, pin: () => KEYED.id });
}
async function through(
  target: ModelTarget,
  call: (net: ProviderNet) => Promise<unknown>,
): Promise<UsageEventInput[]> {
  const { net, recorded } = netFor(target);
  await call(net);
  return recorded;
}

/** A step of a run: the purpose is the one of the run. */
const step: Call = async (purpose) => {
  const target = targetOf('chat', 'fake-model');
  const clock = new FakeClock(1_000);
  const model = new FakeLanguageModel(
    { turns: [{ stream: [{ text: 'done' }], finish: 'stop' }] },
    'fake-model',
    { clock },
  );
  const recorded: UsageEventInput[] = [];
  const stream = createStepStream({
    languageModel: () => model,
    targets: { target: () => target },
    effort: { resolve: (saved) => ({ effective: saved, adjusted: false }), native: () => null },
    usage: { record: (event) => recorded.push(event) },
    clock,
    redactor: { redact: (text: string) => ({ text, hits: 0 }) },
  });
  const parts = stream({
    modelId: target.modelId,
    purpose,
    idempotencyKey: 'run_1:stp_1:0:fake-model:0',
    messages: [{ role: 'user', content: [{ type: 'text', text: 'hello' }] }],
    tools: [],
    attribution: { runId: 'run_1', stepId: 'stp_1' },
    signal: new AbortController().signal,
  });
  for await (const part of parts) void part;
  return recorded;
};
const ask: Call = (purpose) => {
  const target = targetOf('chat', 'fake-model');
  return through(target, (net) =>
    net.oneShot({ modelId: target.modelId, purpose, prompt: 'Name this', maxOutputTokens: 16 }),
  );
};
/** A server without a model list, so the test needs a generation (L04 §5.5). */
const test: Call = () => {
  server.script('GET', '/v1/models', { status: 404, json: { error: { message: 'no route' } } });
  const custom = connection('custom', { baseUrl: `${server.url}/v1` });
  const target = { ...targetOf('chat', 'fake-model'), connection: custom };
  return through(target, async (net) =>
    expect(
      await net.probe({
        connection: target.connection,
        credential: KEYED,
        timeoutMs: 5_000,
        oneTokenModel: target,
      }),
    ).toMatchObject({ ok: true }),
  );
};
const embed: Call = () => {
  server.script('POST', '/v1/embeddings', {
    status: 200,
    json: { data: [{ embedding: [1, 0] }], usage: { prompt_tokens: 3 } },
  });
  const { modelId, ...target } = targetOf('embedding', 'fake-embedding');
  return through({ modelId, ...target }, (net) =>
    net.media.embed({ modelId, texts: ['hello'], mode: 'query' }),
  );
};
const transcribe: Call = () => {
  server.script('POST', '/v1/audio/transcriptions', {
    status: 200,
    json: { text: 'ola', language: 'portuguese', duration: 1 },
  });
  const target = targetOf('transcription', 'whisper-1');
  return through(target, (net) =>
    net.media.transcribe({
      modelId: target.modelId,
      audio: new TextEncoder().encode('test-audio-bytes'),
      mime: 'audio/wav',
    }),
  );
};
const speak: Call = () => {
  server.script('POST', '/v1/audio/speech', {
    status: 200,
    body: new Uint8Array([82, 73, 70, 70]),
  });
  const target = targetOf('speech', 'fake-speech');
  return through(target, (net) => net.media.speak({ modelId: target.modelId, text: 'hello' }));
};

/** The type makes this table grow with the enum. */
const CALLS: Record<UsagePurpose, Call> = {
  chat: step,
  'sub-agent': step,
  automation: step,
  routing: step,
  review: step,
  'explain-failure': step,
  title: ask,
  handoff: ask,
  compaction: ask,
  'token-count': ask,
  embedding: embed,
  'memory-consolidation': ask,
  transcription: transcribe,
  speech: speak,
  ocr: ask,
  probe: ask,
  'connection-test': test,
};

it.each(USAGE_PURPOSES)('L21 AC 1: a "%s" call writes exactly one ledger row', async (purpose) => {
  expect(await CALLS[purpose](purpose)).toMatchObject([{ purpose, status: 'ok' }]);
});

it.each(['precheck', 'summary', 'tool-model'])('L21 AC 1: "%s" is no purpose', (name) => {
  expect(UsagePurposeSchema.safeParse(name).success).toBe(false);
});
