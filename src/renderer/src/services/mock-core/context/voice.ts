import { MAX_AUDIO_BYTES, MAX_AUDIO_MS } from '@koda/contracts/lib/attachment-input';
import type { MessageEntity } from '@koda/contracts/entities/message';
import type { UploadRef } from '@koda/contracts/entities/uploads';
import type { DictationRoute, VoiceSetup } from '@koda/contracts/entities/voice';
import { sha256 } from '../../binary';
import { fail, result } from '../kernel';
import type { MockModel } from '../providers-state';
import type { MockState } from '../state';
import { MockSpeech } from './speech';
import type { ContextHandlers } from './types';
import type { MockContext } from '../handlers/types';

type Attachment = NonNullable<MessageEntity['attachments']>[number];
type Audio = Extract<MessageEntity['blocks'][number], { type: 'audio' }>;
type Spoken = { bytes: Uint8Array; durationMs: number; waveform: number[] };
export class MockVoice {
  readonly transcripts = new Map<string, string>();
  readonly readings = new Map<string, Spoken>();
  readonly speech = new MockSpeech();
}

function ready(state: MockState, model: MockModel) {
  return (
    model.enabled &&
    model.available &&
    model.profile.runtime === 'native' &&
    state.providers.connections.some(
      (c) => c.enabled && c.id === model.connectionId && state.providers.status(c) === 'connected',
    )
  );
}
function route(state: MockState, kind: 'transcription' | 'speech') {
  return state.providers.models.find((m) => m.profile.kind === kind && ready(state, m));
}

export function transcriptionRoute(state: MockState, agentId?: string) {
  const id = agentId && state.agent(agentId).modelId;
  const active = id && state.providers.models.find((m) => m.id === id);
  if (
    active &&
    active.profile.kind === 'chat' &&
    active.profile.input.includes('audio') &&
    ready(state, active)
  )
    return active;
  return route(state, 'transcription');
}

const providerOf = (model: MockModel) => ({
  providerId: model.connectionId,
  model: model.profile.slug,
});
const transcribers = (state: MockState) =>
  state.providers.models.filter((m) => m.profile.kind === 'transcription' && ready(state, m));

/** The way of the microphone, as the Core chooses it (L14 §5.5.1). */
function dictation(state: MockState, agentId?: string): DictationRoute | undefined {
  const choice = state.setting('voice.dictationWith');
  const local = state.voice.speech.state === 'ready' ? ({ kind: 'local' } as const) : undefined;
  if (choice === 'local') return local;
  const model =
    choice === 'auto'
      ? !local && transcriptionRoute(state, agentId)
      : transcribers(state).find((m) => m.id === choice);
  return model ? { kind: 'provider', ...providerOf(model) } : local;
}

function setup(state: MockState): VoiceSetup {
  return {
    with: state.setting('voice.dictationWith') as VoiceSetup['with'],
    language: state.setting('voice.dictationLanguage') as VoiceSetup['language'],
    route: dictation(state) ?? null,
    models: transcribers(state).map((m) => m.id),
    local: state.voice.speech.view(),
    speech: route(state, 'speech')?.id ?? null,
  };
}

function capabilities(state: MockState, agentId?: string) {
  const model = transcriptionRoute(state, agentId),
    speech = !!route(state, 'speech');
  const way = dictation(state, agentId);
  const needs: ('speech-model' | 'transcription-model')[] = [];
  if (!way) needs.push('transcription-model');
  if (!speech) needs.push('speech-model');
  return {
    dictation: !!way,
    speech,
    ...(way ? { route: way } : {}),
    ...(needs.length ? { needs } : {}),
    ...(model ? { via: providerOf(model) } : {}),
  };
}
function transcribe(state: MockState, uploadId: string, agentId?: string) {
  const file = state.files.receipt(uploadId);
  if (!file.mime.startsWith('audio/') || !file.durationMs) fail('voice.unavailable');
  if (file.durationMs > MAX_AUDIO_MS || file.sizeBytes > MAX_AUDIO_BYTES) fail('voice.too_long');
  const text = state.voice.transcripts.get(file.blobId);
  if (text === undefined || !capabilities(state, agentId).dictation) fail('voice.unavailable');
  state.files.cancel(uploadId);
  return result({ text, durationMs: file.durationMs }, state.kernel.head);
}

function speakText(message: MessageEntity, index?: number) {
  if (message.status === 'superseded' || message.status === 'deleted') fail('blob.forbidden');
  const blocks = index === undefined ? message.blocks : message.blocks.slice(index, index + 1);
  const text = blocks
    .map((b) => (b.type === 'text' ? b.markdown : b.type === 'code' ? b.code : ''))
    .join('\n')
    .trim();
  if (!text || message.blocks.length >= 200) fail('voice.unavailable');
  if (text.length > 4000) fail('voice.too_long');
  return text;
}
function audio(title: string, blobId: string, durationMs: number, waveform: number[]): Audio {
  return {
    type: 'audio',
    title: title.slice(0, 80),
    blobId,
    src: 'koda-blob://' + blobId,
    durationSeconds: Math.round(durationMs / 1000),
    waveform,
  };
}
async function speak({ state, sim }: MockContext, messageId: string, index?: number) {
  const log = sim.sessions.all().find((l) => l.messages.some((x) => x.message.id === messageId));
  if (!log || !state.conversations.has(log.conversationId)) fail('blob.forbidden');
  const { stored } = sim.sessions.find(messageId);
  const { message } = stored;
  const text = speakText(message, index);
  const input = state.voice.readings.get(text);
  const model = route(state, 'speech');
  if (!input || !model) fail('voice.unavailable');
  const { bytes, durationMs, waveform } = input;
  const blobId = 'blb_' + (await sha256(bytes));
  if (route(state, 'speech')?.id !== model.id) fail('voice.unavailable');
  if (
    !state.conversations.has(log.conversationId) ||
    text !== speakText(stored.message, index) ||
    stored.message !== message
  )
    fail('db.conflict');
  const block = { ...audio(text, blobId, durationMs, waveform), transcript: text };
  state.files.store({ name: 'speech.wav', mime: 'audio/wav', bytes, blobId }, messageId);
  message.blocks.push(block);
  sim.sessions.append(
    log,
    'message.block_snapshot',
    { messageId: message.id, index: message.blocks.length - 1, block },
    null,
  );
  return result({ audioBlock: block }, sim.sessions.touch(log));
}

export function inspectAttachments(state: MockState, uploads: unknown[]) {
  if (uploads.length > 10) fail('upload.too_large');
  if (new Set(uploads).size !== uploads.length) fail('upload.not_found');
  const refs = uploads.map((id) => state.files.receipt(String(id)));
  if (refs.reduce((n, r) => n + r.sizeBytes, 0) > 200_000_000) fail('upload.too_large');
  return refs;
}
function attachment({ uploadId: _id, ...ref }: UploadRef): Attachment {
  return { ...ref, url: 'koda-blob://' + ref.blobId };
}
export function sendBody(
  state: MockState,
  refs: UploadRef[],
  text: string,
  reply?: string,
  waveforms?: { uploadId: string; waveform: number[] }[],
) {
  const blocks: MessageEntity['blocks'] = text ? [{ type: 'text', markdown: text }] : [];
  for (const file of refs) {
    if (!file.mime.startsWith('audio/')) continue;
    const waveform =
      state.files.transfer(file.uploadId).waveform ??
      waveforms?.find((row) => row.uploadId === file.uploadId)?.waveform;
    if (waveform && file.durationMs)
      blocks.push(audio(file.name, file.blobId, file.durationMs, waveform));
  }
  const extra: Partial<MessageEntity> = {
    ...(refs.length ? { attachments: refs.map(attachment) } : {}),
    ...(reply ? { replyToId: reply as MessageEntity['id'] } : {}),
  };
  return { blocks, extra };
}
export const voiceHandlers = {
  'voice.setup': (_, { state }) => setup(state),
  'voice.capabilities': ({ agentId }, { state }) => capabilities(state, agentId),
  'voice.transcribe': ({ upload, agentId }, { state }) =>
    transcribe(state, upload.uploadId, agentId),
  'voice.speak': ({ messageId, blockIndex }, ctx) => speak(ctx, messageId, blockIndex),
} satisfies ContextHandlers;
