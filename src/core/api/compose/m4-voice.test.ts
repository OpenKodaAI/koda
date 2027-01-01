import { expect, it } from 'vitest';
import { startVisionProvider } from '../../../../test/fixtures/knowledge-provider';
import { pcm } from '../../../../test/fixtures/pcm';
import { desktopFixture, digest, turn, upload, type Desktop } from './m4-fixture';
import { connectCloud, listed } from './m4-knowledge-fixture';

const transcript = 'Segunda escala em Belém.';
const answer = 'Weather station three.';
const wav = pcm(2);
const desktop = desktopFixture(() =>
  startVisionProvider(listed, (req) => {
    if (req.path === '/v1/audio/transcriptions')
      return { status: 200, json: { text: transcript, language: 'portuguese', duration: 1 } };
    if (req.path === '/v1/audio/speech')
      return { status: 200, headers: { 'content-type': 'audio/wav' }, body: wav };
  }),
);

function calls(t: Desktop) {
  return t.server.requests.filter((r) => r.path.startsWith('/v1/audio/')).map((r) => r.body);
}

function ledger(t: Desktop) {
  return t.db
    .prepare(
      `select purpose,agent_id,conversation_id,model_id,calls,status,cost_micro,
    estimate_reason,tokens_total from usage_events where purpose in ('transcription','speech')`,
    )
    .all();
}

const unpriced = {
  calls: 1,
  status: 'ok',
  cost_micro: null,
  estimate_reason: 'no-usage',
  tokens_total: 0,
};

it('L14 AC 8: native dictation consumes the PCM receipt exactly once and leaves the draft to the client', async () => {
  const t = await desktop();
  const { agent, conversationId } = await t.chat();
  const { voice, messages, blobs } = t.client;
  const agentId = agent.id;
  const clip = await upload(t.client, 'dictation.wav', pcm(1));
  const input = { agentId, upload: clip, language: 'pt-BR' };
  expect(await voice.capabilities({ agentId })).toMatchObject({
    dictation: false,
    needs: expect.arrayContaining(['transcription-model']),
  });
  await expect(voice.transcribe(input)).rejects.toMatchObject({ code: 'voice.unavailable' });
  expect(calls(t)).toHaveLength(0);
  expect(ledger(t)).toEqual([]);
  const modelId = await connectCloud(t, 'transcription');
  const via = (await voice.capabilities({ agentId })).via;
  expect(via?.providerId + ':' + via?.model).toBe(modelId);
  expect((await voice.transcribe(input)).value).toEqual({ text: transcript, durationMs: 1000 });
  await expect(voice.transcribe(input)).rejects.toMatchObject({ code: 'upload.not_found' });
  await expect(blobs.read({ blobId: clip.blobId, offset: 0, length: 1 })).rejects.toMatchObject({
    code: 'blob.forbidden',
  });
  expect((await messages.list({ conversationId })).items).toEqual([]);
  expect(calls(t)).toHaveLength(1);
  const [body] = calls(t);
  expect(body?.includes('RIFF')).toBe(true);
  expect(/name="language"\r\n\r\npt\r\n/.test(body ?? '')).toBe(true);
  expect(body?.includes(agentId)).toBe(false);
  expect(ledger(t)).toEqual([
    {
      ...unpriced,
      purpose: 'transcription',
      agent_id: agentId,
      conversation_id: null,
      model_id: modelId,
    },
  ]);
});

async function speak(t: Desktop) {
  const { agent, conversationId } = await t.chat();
  const modelId = await connectCloud(t, 'speech');
  expect(await t.client.voice.capabilities({ agentId: agent.id })).toMatchObject({
    speech: true,
    dictation: false,
  });
  await t.load([turn([{ text: answer }])]);
  const source = await upload(t.client, 'stations.txt', Buffer.from('Station 3.'));
  const {
    value: { runId },
  } = await t.client.sessions.send({
    conversationId,
    text: 'Read the weather report.',
    delivery: 'queue',
    uploadIds: [source.uploadId],
  });
  await t.waitForRun(runId);
  const read = async () =>
    (await t.client.messages.list({ conversationId })).items.find((m) => m.author.kind === 'agent');
  const message = await read();
  if (!message) throw new Error('Expected an agent response');
  const messageId = message.id;
  const input = { messageId, blockIndex: 0, voice: 'alloy' };
  const {
    value: { audioBlock },
  } = await t.client.voice.speak(input);
  const blobId = 'blb_' + digest(wav);
  expect(audioBlock.blobId).toBe(blobId);
  return {
    agentId: agent.id,
    conversationId,
    runId,
    modelId,
    input,
    audioBlock,
    blobId,
    read,
    source,
  };
}

it('L14 AC 9: read aloud commits the agent message, event, owner and WAV and survives a replay', async () => {
  const t = await desktop();
  const { agentId, conversationId, runId, modelId, input, audioBlock, blobId, read } =
    await speak(t);
  const { messageId } = input;
  expect(audioBlock).toMatchObject({
    type: 'audio',
    title: answer,
    transcript: answer,
    durationSeconds: 2,
    src: 'koda-blob://' + blobId,
    waveform: [0.5, ...Array<number>(62).fill(0), 0.25],
  });
  const verify = async () => {
    expect(await read()).toMatchObject({
      id: messageId,
      author: { kind: 'agent', agentId },
      blocks: [{ type: 'text', markdown: answer }, audioBlock],
    });
    expect(
      t.db
        .prepare(
          `select principal,run_id,json_extract(payload,'$.index') as position
      from session_events where message_id=? and type='message.block_closed' and json_extract(payload,'$.block.blobId')=?`,
        )
        .all(messageId, blobId),
    ).toEqual([{ principal: 'system', run_id: runId, position: 1 }]);
    expect(
      t.db.prepare('select owner_kind,owner_id from blob_refs where blob_id=?').all(blobId),
    ).toEqual([{ owner_kind: 'audio_block', owner_id: messageId + ':1' }]);
    const bytes = await t.client.blobs.read({ blobId, offset: 0, length: wav.length });
    expect(bytes.mime).toBe('audio/wav');
    expect(bytes.totalBytes).toBe(wav.length);
    expect(Buffer.from(bytes.bytes, 'base64').equals(wav)).toBe(true);
    expect(ledger(t)).toEqual([
      {
        ...unpriced,
        purpose: 'speech',
        agent_id: agentId,
        conversation_id: conversationId,
        model_id: modelId,
      },
    ]);
    expect(calls(t)).toHaveLength(1);
  };
  const request = JSON.parse(calls(t)[0] ?? '{}') as Record<string, unknown>;
  expect([request.input, request.voice, request.response_format]).toEqual([
    answer,
    input.voice,
    'wav',
  ]);
  await verify();
  await t.restart();
  await t.client.sessions.rebuildProjection({});
  await verify();
});

const outcome = (work: Promise<unknown>) =>
  work.then(
    () => 'allowed',
    (err: { code: string }) => err.code,
  );

it('R510: an erased chat cannot authorize desktop reads or another paid call, but a live upload can still play', async () => {
  const t = await desktop();
  const { conversationId, blobId, input, source } = await speak(t);
  const { blobs, voice, uploads, conversations } = t.client;
  const copy = await upload(t.client, 'duplicate.wav', wav);
  expect(copy.blobId).toBe(blobId);
  const attachment = () => blobs.url({ blobId: source.blobId });
  expect(await outcome(attachment())).toBe('allowed');
  await conversations.delete({ id: conversationId });
  expect((await blobs.read({ blobId, offset: 0, length: 4 })).bytes).toBe(
    wav.subarray(0, 4).toString('base64'),
  );
  await uploads.cancel({ uploadId: copy.uploadId });
  const url = await outcome(blobs.url({ blobId }));
  const read = await outcome(blobs.read({ blobId, offset: 0, length: 1 }));
  const repeat = await outcome(voice.speak(input));
  expect({
    attachment: await outcome(attachment()),
    url,
    read,
    repeat,
    requests: calls(t).length,
    charges: ledger(t).length,
  }).toEqual({
    attachment: 'blob.forbidden',
    url: 'blob.forbidden',
    read: 'blob.forbidden',
    repeat: 'blob.forbidden',
    requests: 1,
    charges: 1,
  });
});

it('R510: an old version cannot start speech when the event writer cannot append to it', async () => {
  const t = await desktop();
  const { input } = await speak(t);
  await t.load([turn([{ text: 'Replacement answer.' }])]);
  const {
    value: { runId },
  } = await t.client.runs.retry({ messageId: input.messageId });
  await t.waitForRun(runId);
  expect(t.db.prepare('select status from messages where id=?').pluck().get(input.messageId)).toBe(
    'superseded',
  );
  const repeat = await outcome(t.client.voice.speak(input));
  expect({ repeat, requests: calls(t).length, charges: ledger(t).length }).toEqual({
    repeat: 'blob.forbidden',
    requests: 1,
    charges: 1,
  });
});
