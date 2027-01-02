import { expect, it, vi } from 'vitest';
import { createMockCore, fixtureId } from '..';
import { fileUpload, installCrypto } from './test-files';
installCrypto();
const agentId = fixtureId('agt', 'nova'),
  conversationId = fixtureId('cnv', 'dm-nova');
const fixture = () => createMockCore({ params: new URLSearchParams('live=off') });
function secondOfSilence() {
  const bytes = new Uint8Array(8044);
  const view = new DataView(bytes.buffer);
  const tag = (offset: number, text: string) => bytes.set(new TextEncoder().encode(text), offset);
  tag(0, 'RIFF');
  view.setUint32(4, 8036, true);
  tag(8, 'WAVEfmt ');
  view.setUint32(16, 16, true);
  view.setUint16(20, 1, true);
  view.setUint16(22, 1, true);
  view.setUint32(24, 8000, true);
  view.setUint32(28, 8000, true);
  view.setUint16(32, 1, true);
  view.setUint16(34, 8, true);
  tag(36, 'data');
  view.setUint32(40, 8000, true);
  bytes.fill(128, 44);
  return bytes;
}
it('L14 AC 8: dictation consumes a real PCM receipt only on success and speech retains its bytes', async () => {
  const core = fixture(),
    { voice, blobs } = core.client;
  const providers = core.state.providers;
  const connection = providers.connections.find(
    (c) => c.enabled && providers.status(c) === 'connected',
  );
  const base = providers.models.find((m) => m.connectionId === connection?.id);
  if (!base || !connection) throw new Error('Connected fixture missing');
  for (const kind of ['transcription', 'speech'] as const)
    providers.models.push({
      ...base,
      id: `${connection.id}:sample-${kind}` as typeof base.id,
      enabled: true,
      available: true,
      profile: { ...base.profile, runtime: 'native', kind, slug: 'sample-' + kind },
    });
  const bytes = secondOfSilence();
  const upload = await fileUpload(core, 'input.wav', bytes);
  core.state.voice.transcripts.set(upload.blobId, 'Hello');
  expect(await voice.capabilities({})).toMatchObject({ dictation: true, speech: true });
  expect(upload.durationMs).toBe(1000);
  expect((await voice.transcribe({ upload })).value).toEqual({ text: 'Hello', durationMs: 1000 });
  await expect(voice.transcribe({ upload })).rejects.toMatchObject({ code: 'upload.not_found' });
  const log = core.sim.sessions.log(conversationId);
  const message = core.sim.sessions.addMessage(log, { kind: 'agent', agentId }, [
    { type: 'text', markdown: 'Hello' },
  ]);
  core.state.voice.readings.set('Hello', { bytes, durationMs: 1000, waveform: [0, 0] });
  const {
    value: { audioBlock },
  } = await voice.speak({ messageId: message.id });
  expect(audioBlock).toMatchObject({ type: 'audio', blobId: upload.blobId, durationSeconds: 1 });
  expect((await blobs.read({ blobId: upload.blobId, offset: 0, length: 4 })).bytes).toBe(
    'UklGRg==',
  );
  const { stored } = core.sim.sessions.find(message.id);
  for (const status of ['superseded', 'deleted'] as const) {
    stored.message = { ...message, status };
    await expect(voice.speak({ messageId: message.id })).rejects.toMatchObject({
      code: 'blob.forbidden',
    });
    expect(stored.message.blocks).toHaveLength(2);
  }
  connection.enabled = false;
  expect(await voice.capabilities({})).toMatchObject({ dictation: false, speech: false });
  core.dispose();
});
it('L07 AC 19: compacts only active turns, preserving messages and reporting estimated sections', async () => {
  const core = fixture(),
    c = core.client.context,
    query = { conversationId };
  const native = core.state.providers.models.find((m) => m.profile.runtime === 'native');
  if (!native) throw new Error('Native fixture missing');
  core.state.conversation(conversationId).modelId = native.id;
  const log = core.sim.sessions.log(conversationId);
  log.messages = [];
  await expect(c.compact(query)).rejects.toMatchObject({ code: 'context.nothing_to_compact' });
  await expect(c.summary({ compactionId: fixtureId('cmp', 'missing') })).rejects.toMatchObject({
    code: 'context.no_summary',
  });
  for (let n = 0; n < 3; n++) {
    core.sim.sessions.addMessage(log, { kind: 'user' }, [
      { type: 'text', markdown: ' apple'.repeat(2000) },
    ]);
    core.sim.sessions.addMessage(log, { kind: 'agent', agentId }, [
      { type: 'text', markdown: 'Received.' },
    ]);
  }
  const usage = await c.usage(query);
  expect(usage.source).toBe('estimate');
  expect((await c.inspect(query)).length).toBeGreaterThan(0);
  const {
    value: { compactionId },
  } = await c.compact(query);
  expect((await c.compactions(query)).items[0]).toMatchObject({
    id: compactionId,
    status: 'applied',
  });
  expect((await c.summary({ compactionId })).markdown).toContain('apple');
  expect((await c.usage(query)).usedTokens!).toBeLessThan(usage.usedTokens!);
  expect(log.messages).toHaveLength(6);
  core.dispose();
});
it('L14 AC 5: verifies attachment claims before consuming any and keeps their bytes with the message', async () => {
  const core = fixture(),
    c = core.client;
  const upload = await fileUpload(core, 'note.txt', 'hello');
  await expect(
    c.sessions.send({
      conversationId,
      delivery: 'queue',
      text: '',
      uploadIds: [upload.uploadId, 'missing'],
    }),
  ).rejects.toMatchObject({ code: 'upload.not_found' });
  const {
    value: { messageId },
  } = await c.sessions.send({
    conversationId,
    delivery: 'queue',
    text: '',
    uploadIds: [upload.uploadId],
  });
  expect(core.sim.sessions.find(messageId).stored.message.attachments?.[0]).toMatchObject({
    blobId: upload.blobId,
  });
  await c.uploads.cancel({ uploadId: upload.uploadId });
  expect((await c.blobs.read({ blobId: upload.blobId, offset: 0, length: 5 })).totalBytes).toBe(5);
  core.dispose();
});
it('reports missing voice routes and rejects unknown messages before rendering speech', async () => {
  const core = fixture(),
    v = core.client.voice;
  expect(await v.capabilities({ agentId })).toMatchObject({ dictation: false, speech: false });
  const upload = await fileUpload(core, 'note.txt', 'hello');
  await expect(v.transcribe({ upload })).rejects.toMatchObject({ code: 'voice.unavailable' });
  await expect(v.speak({ messageId: fixtureId('msg', 'absent') })).rejects.toMatchObject({
    code: 'blob.forbidden',
  });
  core.dispose();
});

function audioChat() {
  const core = fixture();
  const { providers } = core.state;
  const connection = providers.connections.find(
    (c) => c.enabled && providers.status(c) === 'connected',
  );
  const chat = providers.models.find(
    (m) => m.connectionId === connection?.id && m.profile.kind === 'chat',
  );
  if (!connection || !chat) throw new Error('Connected chat fixture missing');
  chat.enabled = true;
  chat.available = true;
  chat.profile = { ...chat.profile, runtime: 'native', input: ['text', 'audio'] };
  Object.assign(core.state.agent(agentId), { providerId: connection.id, modelId: chat.id });
  return { core, connection, chat };
}

it('R501: the active audio chat handles dictation before specialists, never speech', async () => {
  const { core, chat, connection } = audioChat();
  const { providers } = core.state;
  const { voice } = core.client;
  expect(await voice.capabilities({})).toMatchObject({ dictation: false });
  const route = {
    dictation: true,
    speech: false,
    via: { providerId: connection.id, model: chat.profile.slug },
  };
  expect(await voice.capabilities({ agentId })).toMatchObject(route);
  const clip = await fileUpload(core, 'sample.wav', secondOfSilence());
  core.state.voice.transcripts.set(clip.blobId, 'One second');
  expect((await voice.transcribe({ agentId, upload: clip })).value.text).toBe('One second');
  const fallback: typeof chat = {
    ...chat,
    id: `${connection.id}:fallback-audio` as typeof chat.id,
    profile: { ...chat.profile, kind: 'transcription', slug: 'fallback-audio' },
  };
  providers.models.push(fallback);
  expect(await voice.capabilities({ agentId })).toMatchObject(route);
  chat.profile.runtime = 'claude-cli';
  expect((await voice.capabilities({ agentId })).via?.model).toBe('fallback-audio');
  fallback.profile.runtime = 'claude-cli';
  expect((await voice.capabilities({ agentId })).dictation).toBe(false);
  fallback.profile.runtime = 'native';
  connection.enabled = false;
  expect(await voice.capabilities({ agentId })).toMatchObject({ dictation: false, speech: false });
  core.dispose();
});

it('R501: media ingestion follows the same agent route and rechecks its availability', async () => {
  const { core, chat } = audioChat();
  const { knowledge } = core.client;
  const clip = await fileUpload(core, 'sample.wav', secondOfSilence());
  const { value } = await knowledge.addFiles({ agentId, uploads: [clip], transcribeMedia: true });
  const id = value.items[0]!.id;
  expect((await knowledge.get({ id })).transcribeMedia).toBe(true);
  chat.available = false;
  await expect(knowledge.setMediaReading({ id, transcribeMedia: true })).rejects.toMatchObject({
    code: 'voice.unavailable',
  });
  await knowledge.setMediaReading({ id, transcribeMedia: false });
  expect((await knowledge.get({ id })).transcribeMedia).toBe(false);
  core.dispose();
});

it('L14 §5.5.1: dictates on this computer once its model arrived, and keeps the choice of a person', async () => {
  const core = fixture();
  const { voice, settings } = core.client;
  const { speech } = core.state.voice;
  const local = async () => (await voice.setup({})).local;
  expect(await local()).toMatchObject({ state: 'absent', received: 0 });
  speech.fails = 'network';
  await voice.downloadModel({});
  await vi.waitFor(async () =>
    expect(await local()).toMatchObject({ state: 'failed', problem: 'network' }),
  );
  await voice.removeModel({});
  speech.state = 'ready';
  expect(await voice.capabilities({})).toMatchObject({
    dictation: true,
    route: { kind: 'local' },
    speech: false,
  });
  const template = core.state.providers.models.find(
    (m) =>
      m.enabled &&
      m.available &&
      m.profile.runtime === 'native' &&
      core.state.providers.connections.some(
        (c) => c.id === m.connectionId && core.state.providers.status(c) === 'connected',
      ),
  )!;
  const id: typeof template.id = `${template.connectionId}:hears`;
  core.state.providers.models.push({
    ...template,
    id,
    profile: { ...template.profile, kind: 'transcription', slug: 'hears' },
  });
  expect(await voice.setup({})).toMatchObject({ route: { kind: 'local' }, models: [id] });
  await settings.set({ key: 'voice.dictationWith', value: id });
  expect((await voice.setup({})).route).toMatchObject({ kind: 'provider', model: 'hears' });
  core.dispose();
});
it('L14 §5.5.2: answers for the microphone of the system', async () => {
  const core = fixture();
  const { voice } = core.client;
  core.state.voice.speech.microphone = 'not-determined';
  core.state.voice.speech.answer = 'denied';
  expect((await voice.allowMicrophone({ action: 'ask' })).value.state).toBe('denied');
  expect(await voice.microphone({})).toEqual({ state: 'denied' });
  core.dispose();
});
