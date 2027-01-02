import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { startFakeProviderServer, type FakeProviderServer } from '../../../test/fake-provider-http';
import type { ModelTarget } from './ports';
import { KEYED, PROFILE, connection, testNet } from './testing';

let server: FakeProviderServer;
beforeEach(async () => {
  server = await startFakeProviderServer();
});
afterEach(async () => {
  await server.close();
});

function fixture(
  kind: ModelTarget['profile']['kind'],
  slug = kind === 'transcription' ? 'whisper-1' : 'fake-' + kind,
) {
  const conn = connection('openai');
  const modelId = conn.id + ':' + slug;
  const target: ModelTarget = {
    modelId,
    slug,
    connection: conn,
    credential: KEYED,
    source: 'api',
    profile: {
      ...PROFILE,
      slug,
      kind,
      ...(kind === 'embedding'
        ? {
            embedding: {
              dimensions: 2,
              recallFloor: 0.3,
              vectorOnlyFloor: 0.68,
              queryPrefix: 'q: ',
              documentPrefix: 'doc: ',
            },
          }
        : {}),
    },
  };
  const resolve = vi.fn(() => target);
  const pin = vi.fn(() => KEYED.id);
  const { net, recorded } = testNet(server.url, { targets: { target: resolve }, pin });
  return { modelId, media: net.media, recorded, resolve, pin, oneShot: net.oneShot };
}

it('resolves a background request against its agent pin before any network access', async () => {
  const { modelId, media, pin, resolve, oneShot } = fixture('transcription');
  const agentId = 'agt_01JZ0000000000000000000004';
  const attribution = { agentId } as const;
  resolve.mockImplementation(() => {
    throw new Error('unavailable');
  });
  const request = { modelId, attribution };
  await expect(
    media.transcribe({ ...request, audio: new Uint8Array(1), mime: 'audio/wav' }),
  ).rejects.toThrow('unavailable');
  await expect(media.speak({ ...request, text: 'hello' })).rejects.toThrow('unavailable');
  await expect(
    oneShot({ ...request, purpose: 'ocr', prompt: 'read', maxOutputTokens: 10 }),
  ).rejects.toThrow('unavailable');
  expect(pin.mock.calls).toEqual(Array(3).fill([agentId, modelId]));
  expect(resolve.mock.calls).toEqual(Array(3).fill([modelId, KEYED.id]));
  await expect(media.embed({ modelId, texts: ['text'], mode: 'query' })).rejects.toThrow(
    'unavailable',
  );
  expect(pin).toHaveBeenCalledTimes(3);
  expect(resolve).toHaveBeenLastCalledWith(modelId, undefined);
});

it('L04 §5.10: keeps interrupted media usage unknown only after a possible charge', async () => {
  const { media, modelId, recorded } = fixture('transcription');
  server.script(
    'POST',
    '/v1/audio/transcriptions',
    { reset: true },
    { status: 429, json: { error: { message: 'try later' } } },
    { status: 200, headers: { connection: 'close' }, text: 'invalid' },
  );
  async function interrupted() {
    const delivery = { possibleCharge: false };
    await expect(
      media.transcribe({ modelId, audio: new Uint8Array(4), mime: 'audio/wav', delivery }),
    ).rejects.toThrow();
    return delivery.possibleCharge;
  }
  const reset = await interrupted();
  const rejected = await interrupted();
  const malformed = await interrupted();
  await server.close();
  const refused = await interrupted();
  expect(server.requests).toHaveLength(3);
  expect(recorded.map((row) => row.usage)).toEqual([null, {}, null, {}]);
  expect([reset, rejected, malformed, refused]).toEqual([true, false, true, false]);
});

it('L14 §5.5: sends the language to gpt-transcribe in the list that it takes', async () => {
  const { modelId, media } = fixture('transcription', 'gpt-transcribe');
  server.script('POST', '/v1/audio/transcriptions', { status: 200, json: { text: 'ola' } });
  const audio = new Uint8Array(1);
  await media.transcribe({ modelId, audio, mime: 'audio/webm', language: 'pt-BR' });
  const body = server.requests[0]?.body;
  expect(body).toMatch(/name="languages\[\]"\r\n\r\npt\r\n/);
  expect(body).not.toMatch(/name="language"/);
});

it('L14 AC 8: transcribes only audio bytes over the metered multipart transport', async () => {
  const { modelId, media, recorded } = fixture('transcription');
  server.script('POST', '/v1/audio/transcriptions', {
    status: 200,
    json: { text: 'ola', language: 'portuguese', duration: 1 },
  });
  const audio = new TextEncoder().encode('test-audio-bytes');
  await expect(
    media.transcribe({ modelId, audio, mime: 'audio/wav', language: 'pt' }),
  ).resolves.toBe('ola');
  expect(server.requests).toHaveLength(1);
  const [request] = server.requests;
  expect(request?.body).toContain('test-audio-bytes');
  expect(request?.body).toMatch(/name="language"\r\n\r\npt/);
  expect(recorded).toMatchObject([
    { modelId, purpose: 'transcription', status: 'ok', usage: null, estimateReason: 'no-usage' },
  ]);
});

it('L14 AC 9: requests and returns waveform audio without inventing speech tokens', async () => {
  const { modelId, media, recorded } = fixture('speech');
  const bytes = new Uint8Array([82, 73, 70, 70, 0, 255, 127]);
  server.script('POST', '/v1/audio/speech', { status: 200, body: bytes });
  const result = await media.speak({ modelId, text: 'hello', voice: 'alloy' });
  expect([...result]).toEqual([...bytes]);
  expect(JSON.parse(server.requests[0]?.body ?? '{}')).toMatchObject({
    input: 'hello',
    voice: 'alloy',
    response_format: 'wav',
  });
  expect(recorded).toMatchObject([{ purpose: 'speech', status: 'ok', usage: null }]);
});

it('L11 AC 14: separates queries from documents and meters each physical batch', async () => {
  const { modelId, media, recorded } = fixture('embedding');
  const batch = (count: number) => ({
    status: 200,
    json: {
      data: Array.from({ length: count }, (_, index) => ({ embedding: [0.25, 0.75], index })),
      usage: { prompt_tokens: count * 2, total_tokens: count * 2 },
    },
  });
  server.script('POST', '/v1/embeddings', batch(2048), batch(1), batch(1));
  const docs = await media.embed({
    modelId,
    texts: Array.from({ length: 2049 }, () => 'item'),
    mode: 'passage',
  });
  expect(docs).toHaveLength(2049);
  const query = await media.embed({ modelId, texts: ['topic'], mode: 'query' });
  expect(query).toEqual([[0.25, 0.75]]);
  expect(server.requests.map((r) => JSON.parse(r.body) as unknown).slice(1)).toMatchObject([
    { input: ['doc: item'] },
    { input: ['q: topic'] },
  ]);
  expect(recorded.map((event) => event.usage?.inputTokens)).toEqual([4096, 2, 2]);
  expect(recorded.every((event) => event.purpose === 'embedding')).toBe(true);
  expect(new Set(recorded.map((row) => row.idempotencyKey)).size).toBe(3);
});

it('L09 §5.13: the rows of the batches take the place of the call one after the other (R5755)', async () => {
  const { modelId, media, recorded } = fixture('embedding');
  const answer = (count: number) => ({
    status: 200,
    json: { data: Array.from({ length: count }, (_, index) => ({ embedding: [0, 1], index })) },
  });
  server.script('POST', '/v1/embeddings', answer(2048), answer(2048));
  const parts: [number, number][] = [];
  await media.embed({
    modelId,
    texts: Array.from({ length: 4096 }, () => 'item'),
    mode: 'passage',
    settle: (left = 0) => {
      const before = recorded.length;
      queueMicrotask(() => parts.push([left, recorded.length - before]));
    },
  });
  expect(parts).toEqual([
    [0.5, 1],
    [0, 1],
  ]);
});

it.each(
  [[{ embedding: [1] }], [], [{ embedding: [1, 2] }, { embedding: [2, 3] }]].map((data) => ({
    data,
  })),
)('fails closed for wrong vector shapes ($data)', async ({ data }) => {
  const { modelId, media, recorded } = fixture('embedding');
  server.script('POST', '/v1/embeddings', { status: 200, json: { data } });
  await expect(media.embed({ modelId, texts: ['test'], mode: 'query' })).rejects.toMatchObject({
    code: 'provider.bad_response',
  });
  expect(recorded).toMatchObject([{ purpose: 'embedding', status: 'error', usage: null }]);
});

it('refuses unsupported model kinds before egress or billing', async () => {
  const { modelId, media, recorded } = fixture('chat');
  await expect(media.speak({ modelId, text: 'private' })).rejects.toMatchObject({
    code: 'model.unavailable',
  });
  await expect(
    media.transcribe({ modelId, audio: new Uint8Array(), mime: 'audio/webm' }),
  ).rejects.toMatchObject({ code: 'model.unavailable' });
  await expect(media.embed({ modelId, texts: ['private'], mode: 'passage' })).rejects.toMatchObject(
    { code: 'model.unavailable' },
  );
  expect(server.requests).toHaveLength(0);
  expect(recorded).toHaveLength(0);
});

it('does not retry a server error behind the ledger', async () => {
  const { modelId, media, recorded } = fixture('speech');
  server.script('POST', '/v1/audio/speech', {
    status: 503,
    json: { error: { message: 'unavailable' } },
  });
  await expect(media.speak({ modelId, text: 'hello' })).rejects.toMatchObject({
    code: expect.stringMatching(/^provider\./),
  });
  expect(server.requests).toHaveLength(1);
  expect(recorded).toMatchObject([{ purpose: 'speech', status: 'error' }]);
});

it('keeps reported transcription usage and the initiating agent on one ledger row', async () => {
  const { modelId, media, recorded } = fixture('transcription');
  server.script('POST', '/v1/audio/transcriptions', {
    status: 200,
    json: { text: 'hola', usage: { type: 'tokens', input_tokens: 7, output_tokens: 3 } },
  });
  await media.transcribe({
    modelId,
    audio: new Uint8Array([1, 2, 3]),
    mime: 'audio/ogg',
    language: 'es-MX',
    attribution: { agentId: 'agt_1' },
  });
  expect(recorded).toMatchObject([
    {
      purpose: 'transcription',
      attribution: { agentId: 'agt_1' },
      usage: { inputTokens: 7, outputTokens: 3 },
    },
  ]);
  expect(server.requests[0]?.body).toMatch(/name="language"\r\n\r\nes\r\n/);
});

it('does not send empty embedding inputs or bill an extra batch', async () => {
  const { modelId, media, recorded } = fixture('embedding');
  expect(await media.embed({ modelId, texts: [], mode: 'passage' })).toEqual([]);
  expect(server.requests).toHaveLength(0);
  expect(recorded).toHaveLength(0);
});
