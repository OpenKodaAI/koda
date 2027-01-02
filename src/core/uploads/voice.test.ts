import { afterEach, beforeEach, describe, it, expect } from 'vitest';
import { migratedTestDb, seedSession, type MigratedTestDb } from '../db/testing';
import { desktop, device, testUpload } from './test-upload';
import { accessible, addMessage, fakeVoice } from './test-message';
import { pcm } from './media-fixtures';
import { createVoice } from './voice';
import { KodaError } from '../kernel';

let t: MigratedTestDb;
let u: ReturnType<typeof testUpload>;
let f: ReturnType<typeof fakeVoice>;
let m: ReturnType<typeof seedSession>;
let voice: ReturnType<typeof createVoice>;
beforeEach(() => {
  t = migratedTestDb();
  u = testUpload(t);
  f = fakeVoice(u, t.logger);
  m = seedSession(t.db, t.ids);
  voice = createVoice(u.deps, u.api.claims, {
    visibility: accessible,
    provider: f.provider,
    dictation: f.dictation,
    appendAudio(tx, messageId, block) {
      tx.conn
        .prepare("UPDATE messages SET blocks=json_insert(blocks,'$[#]',json(?)) WHERE id=?")
        .run(JSON.stringify(block), messageId);
    },
  });
});
afterEach(async () => {
  f.close();
  await u.close();
  t.close();
});

it('L14 AC 8 selects an available transcription path, records usage once and consumes dictation only on success', async () => {
  expect(await voice.capabilities({}, desktop)).toEqual({
    dictation: false,
    speech: false,
    needs: ['transcription-model', 'speech-model'],
  });
  const upload = await u.put(pcm(), 'clip.wav');
  await expect(voice.transcribe({ upload }, desktop)).rejects.toMatchObject({
    code: 'voice.unavailable',
  });
  f.paths.transcription = f.remote;
  expect(await voice.capabilities({ agentId: m.agentId }, desktop)).toMatchObject({
    dictation: true,
    via: { model: 'transcribe' },
    needs: ['speech-model'],
  });
  await expect(voice.transcribe({ upload }, device)).rejects.toMatchObject({
    code: 'upload.not_found',
  });
  const call = () => voice.transcribe({ upload, language: 'pt-BR', agentId: m.agentId }, desktop);
  const outcomes = await Promise.allSettled([call(), call()]);
  expect(outcomes[0]).toMatchObject({
    status: 'fulfilled',
    value: { value: { text: 'Transcribed words', durationMs: 1000 } },
  });
  expect(outcomes[1]).toMatchObject({ status: 'rejected' });
  expect(f.calls).toMatchObject([
    { purpose: 'transcription', language: 'pt-BR', agentId: m.agentId },
  ]);
  expect(t.db.conn.prepare('SELECT purpose,agent_id FROM usage_events').all()).toEqual([
    { purpose: 'transcription', agent_id: m.agentId },
  ]);
  expect(u.deps.blobs.info(upload.blobId)?.refs).toBe(0);
});
it('keeps failed dictation available for retry and refuses invented audio metadata', async () => {
  f.paths.transcription = f.remote;
  const upload = await u.put(pcm(), 'clip.wav');
  f.provider.transcribe = async () => {
    throw new KodaError('voice.unavailable');
  };
  await expect(voice.transcribe({ upload }, desktop)).rejects.toMatchObject({
    code: 'voice.unavailable',
  });
  expect(u.deps.blobs.info(upload.blobId)?.refs).toBe(1);
  const text = await u.put(Buffer.from('ordinary bytes'));
  await expect(
    voice.transcribe({ upload: { ...text, mime: 'audio/wav', durationMs: 20 } }, desktop),
  ).rejects.toMatchObject({ code: 'voice.unavailable' });
  const large = await u.put(pcm(601), 'long.wav');
  await expect(
    voice.transcribe({ upload: { ...large, durationMs: 20 } }, desktop),
  ).rejects.toMatchObject({ code: 'voice.too_long' });
});
it('L14 AC 9 appends an audio block with actual duration, 64 PCM peaks and a charged WAV request', async () => {
  const messageId = addMessage(u, m);
  f.paths.speech = f.speech;
  const {
    value: { audioBlock },
  } = await voice.speak({ messageId, voice: 'chosen', blockIndex: 0 }, desktop);
  expect(audioBlock.waveform).toHaveLength(64);
  expect(audioBlock.waveform[0]).toBe(0.5);
  expect(audioBlock).toMatchObject({ durationSeconds: 2, transcript: 'Read aloud', type: 'audio' });
  expect(f.calls).toMatchObject([
    { modelId: f.speech, purpose: 'speech', format: 'wav', text: 'Read aloud', voice: 'chosen' },
  ]);
  expect(t.db.conn.prepare('SELECT purpose,agent_id FROM usage_events').all()).toEqual([
    { purpose: 'speech', agent_id: m.agentId },
  ]);
  expect(
    t.db.conn
      .prepare("SELECT owner_id FROM blob_refs WHERE owner_kind='audio_block'")
      .pluck()
      .get(),
  ).toBe(messageId + ':1');
  expect(t.feed.read(0)).toMatchObject({
    type: 'items',
    items: expect.arrayContaining([
      expect.objectContaining({ topic: 'conversations', entityId: m.conversationId }),
    ]),
  });
});
it('refuses overlong text and rechecks edits and retries before committing speech', async () => {
  f.paths.speech = f.speech;
  const long = addMessage(u, m, 'x'.repeat(4001));
  await expect(voice.speak({ messageId: long }, desktop)).rejects.toMatchObject({
    code: 'voice.too_long',
  });
  const messageId = addMessage(u, m);
  f.provider.speak = async () => {
    t.db.conn.prepare("UPDATE messages SET blocks='[]' WHERE id=?").run(messageId);
    return pcm();
  };
  await expect(voice.speak({ messageId }, desktop)).rejects.toMatchObject({ code: 'db.conflict' });
  const previous = addMessage(u, m);
  f.provider.speak = async () => {
    t.db.conn.prepare("UPDATE messages SET status='superseded' WHERE id=?").run(previous);
    return pcm();
  };
  await expect(voice.speak({ messageId: previous }, desktop)).rejects.toMatchObject({
    code: 'blob.forbidden',
  });
  expect(
    t.db.conn
      .prepare("SELECT count(*) FROM blob_refs WHERE owner_kind='audio_block'")
      .pluck()
      .get(),
  ).toBe(0);
});
describe('L14 §5.5.1: the way of a dictation', () => {
  const put = () => u.put(pcm(), 'clip.wav');
  const say = async (language?: string) =>
    (await voice.transcribe({ upload: await put(), ...(language ? { language } : {}) }, desktop))
      .value.text;
  const provider = (id: string) => ({
    kind: 'provider',
    providerId: id.split(':')[0],
    model: id.split(':')[1],
  });

  it('stays on this computer without a choice, and costs nothing', async () => {
    f.choice.ready = true;
    f.paths.transcription = f.remote;
    expect(await voice.capabilities({}, desktop)).toMatchObject({
      dictation: true,
      route: { kind: 'local' },
      // An attached recording still goes to the provider.
      via: { model: 'transcribe' },
    });
    expect(await say()).toBe('Heard here');
    expect(f.calls).toEqual([]);
    expect(t.db.conn.prepare('SELECT count(*) FROM usage_events').pluck().get()).toBe(0);
  });

  it('works on this computer with no provider at all, also for the phone', async () => {
    f.choice.ready = true;
    expect(await voice.capabilities({}, device)).toEqual({
      dictation: true,
      speech: false,
      route: { kind: 'local' },
      needs: ['speech-model'],
    });
  });

  it('goes to the model that a person chose, and to no other when it is gone', async () => {
    f.choice.ready = true;
    f.choice.with = f.nearby as never;
    f.paths.transcription = f.remote;
    expect((await voice.capabilities({}, desktop)).route).toEqual(provider(f.nearby));
    expect(await say()).toBe('Transcribed words');
    expect(f.calls).toMatchObject([{ modelId: f.nearby }]);

    f.provider.transcribers = () => [f.remote];
    expect((await voice.capabilities({}, desktop)).route).toEqual({ kind: 'local' });
    f.choice.ready = false;
    expect(await voice.capabilities({}, desktop)).toMatchObject({
      dictation: false,
      needs: ['transcription-model', 'speech-model'],
    });
    await expect(say()).rejects.toMatchObject({ code: 'voice.unavailable' });
  });

  it('never leaves this computer when a person said so', async () => {
    f.choice.with = 'local';
    f.paths.transcription = f.remote;
    expect((await voice.capabilities({}, desktop)).dictation).toBe(false);
    await expect(say()).rejects.toMatchObject({ code: 'voice.unavailable' });
    expect(f.calls).toEqual([]);
  });

  it('takes the language of the settings, unless the recording has its own', async () => {
    f.choice.ready = true;
    await say();
    f.choice.language = 'de';
    await say();
    await say('pt-BR');
    // One that the model of this computer does not offer is found by itself.
    await say('xx');
    expect(f.heard).toEqual([undefined, 'de', 'pt', undefined]);
  });

  it('drops the answer when the way changed while it listened', async () => {
    f.paths.transcription = f.remote;
    const upload = await put();
    const sent = voice.transcribe({ upload }, desktop);
    f.choice.with = 'local';
    await expect(sent).rejects.toMatchObject({ code: 'voice.unavailable' });
    expect(f.calls).toEqual([]);
  });

  it('tells the settings everything about it', async () => {
    f.paths.speech = f.speech;
    expect(await voice.setup()).toMatchObject({
      with: 'auto',
      language: 'auto',
      route: null,
      models: [f.remote, f.nearby],
      local: { state: 'absent' },
      speech: f.speech,
    });
    expect(await voice.microphone()).toEqual({ state: 'not-determined' });
    expect(await voice.allowMicrophone({ action: 'settings' })).toMatchObject({
      value: { state: 'not-determined', openedSettings: true },
    });
  });
});
