import { toStoredTopic } from '@koda/contracts/topics';
import * as z from 'zod';
import { MessageBlockSchema, AudioBlockSchema } from '@koda/contracts/entities/message-blocks';
import type { ContextCaller, ContextService } from '@koda/contracts/rpc/context-service';
import type { Principal } from '@koda/contracts/principal';
import { KodaError } from '../kernel';
import { messageLocation } from './attachment-store';
import type { BlobVisibility } from './blob-owners';
import { blobUrl } from './blobs';
import { createDictation, modelOf, sameWay } from './dictation';
import { FILE_BYTES, MAX_AUDIO_BYTES } from './media-schema';
import type { UploadClaims } from './ports';
import { discardReceipt } from './receipts';
import type { UploadResources } from './resources';
import { readBlob } from './source';
import { audioAllowed } from './transcripts';
import type { VoiceProvider, AudioWriter, DictationPorts } from './voice-ports';

export interface VoiceDeps extends AudioWriter {
  provider: VoiceProvider;
  visibility: BlobVisibility;
  dictation: DictationPorts;
}
type Dictation = Parameters<ContextService<'voice'>['transcribe']>[0] & {
  agentId?: string | undefined;
};
type Speech = Parameters<ContextService<'voice'>['speak']>[0];
const MAX_TEXT = 4000;
const blocks = z.array(MessageBlockSchema).max(200);

function spokenText(raw: string, blockIndex?: number) {
  const all = blocks.parse(JSON.parse(raw));
  const which = blockIndex === undefined ? all : all.slice(blockIndex, blockIndex + 1);
  const text = which
    .flatMap((block) => {
      if (block.type === 'text') return [block.markdown];
      if (block.type === 'code') return [block.code];
      return [];
    })
    .join('\n')
    .trim();
  if (!text || all.length === 200) throw new KodaError('voice.unavailable');
  if (text.length > MAX_TEXT) throw new KodaError('voice.too_long');
  return { text, index: all.length };
}

export function createVoice(deps: UploadResources, claims: UploadClaims, ports: VoiceDeps) {
  const { provider, visibility } = ports;
  const { speech, microphone } = ports.dictation;
  const { db, blobs, feed } = deps;
  const dictation = createDictation(provider, ports.dictation);
  function mayUse(principal: Principal, agentId?: string) {
    if (agentId && principal !== 'local-desktop' && !visibility.agent(principal, agentId))
      throw new KodaError('blob.forbidden');
  }
  const capabilities: ContextService<'voice'>['capabilities'] = ({ agentId }, { principal }) => {
    mayUse(principal, agentId);
    const { transcription, speech } = provider.paths(agentId);
    const route = dictation.route(agentId);
    const needs: ('speech-model' | 'transcription-model')[] = [];
    if (!route) needs.push('transcription-model');
    if (!speech) needs.push('speech-model');
    return {
      dictation: !!route,
      speech: !!speech,
      ...(route ? { route } : {}),
      ...(transcription ? { via: modelOf(transcription) } : {}),
      ...(needs.length ? { needs } : {}),
    };
  };
  async function transcribe(input: Dictation, { principal }: ContextCaller) {
    const { agentId, language } = input;
    const { uploadId } = input.upload;
    return deps.mutex.run(uploadId, async () => {
      const file = claims.inspect(principal, uploadId);
      if (!file.mime.startsWith('audio/') || !file.durationMs)
        throw new KodaError('voice.unavailable');
      if (!audioAllowed(file)) throw new KodaError('voice.too_long');
      mayUse(principal, agentId);
      const way = dictation.way(agentId);
      if (!way) throw new KodaError('voice.unavailable');
      const audio = await readBlob(deps, file.blobId, MAX_AUDIO_BYTES);
      mayUse(principal, agentId);
      if (
        claims.inspect(principal, uploadId).blobId !== file.blobId ||
        !sameWay(dictation.way(agentId), way)
      )
        throw new KodaError('voice.unavailable');
      const value = await dictation.transcribe(way, {
        principal,
        agentId,
        language,
        audio,
        mime: file.mime,
      });
      const text = z.string().max(65536).parse(value);
      db.write((tx) => {
        claims.inspect(principal, uploadId);
        discardReceipt(deps, tx, uploadId);
      });
      return { value: { text, durationMs: file.durationMs }, changeSeq: feed.head() };
    });
  }
  function load(principal: Principal, messageId: string) {
    const { conversationId, agentId } = messageLocation(deps, messageId);
    if (!visibility.conversation(principal, conversationId)) throw new KodaError('blob.forbidden');
    // Earlier versions stay readable, but cannot receive another audio block.
    const raw = db.conn
      .prepare("SELECT blocks FROM messages WHERE id=? AND status!='superseded'")
      .pluck()
      .get(messageId);
    if (typeof raw !== 'string') throw new KodaError('blob.forbidden');
    return { conversationId, raw, agentId: agentId ?? undefined };
  }
  async function speak({ messageId, blockIndex, voice }: Speech, { principal }: ContextCaller) {
    return deps.mutex.run('speech:' + messageId, async () => {
      const { conversationId, raw, agentId } = load(principal, messageId);
      const { text, index } = spokenText(raw, blockIndex);
      mayUse(principal, agentId);
      const modelId = provider.paths(agentId).speech;
      if (!modelId) throw new KodaError('voice.unavailable');
      const bytes = await provider.speak({
        purpose: 'speech',
        format: 'wav',
        text,
        voice,
        modelId,
        agentId,
        conversationId,
        principal,
      });
      if (bytes.byteLength > FILE_BYTES) throw new KodaError('voice.too_long');
      const wave = await deps.media.wave(bytes);
      const hold = deps.quota.reserveWorkspace(bytes.length, 'upload');
      try {
        const owner = { kind: 'audio_block' as const, id: messageId + ':' + index };
        const block = (id: string) =>
          AudioBlockSchema.parse({
            type: 'audio',
            title: text.slice(0, 80),
            transcript: text,
            durationSeconds: Math.round(wave.durationMs / 1000),
            blobId: id,
            src: blobUrl(id),
            waveform: wave.waveform,
          });
        const result = await blobs.put(bytes, owner, {
          mime: 'audio/wav',
          bind(tx, id) {
            const current = load(principal, messageId);
            if (
              current.raw !== raw ||
              current.conversationId !== conversationId ||
              current.agentId !== agentId
            )
              throw new KodaError('db.conflict');
            ports.appendAudio(tx, messageId, block(id));
            const appended = blocks.parse(JSON.parse(load(principal, messageId).raw))[index];
            if (appended?.type !== 'audio' || appended.blobId !== id)
              throw new KodaError('db.conflict');
            feed.append(tx, [{ ...toStoredTopic('conversation:' + conversationId), op: 'upsert' }]);
          },
        });
        return { value: { audioBlock: block(result.id) }, changeSeq: feed.head() };
      } finally {
        hold.release();
      }
    });
  }
  return {
    capabilities,
    transcribe,
    speak,
    setup: dictation.setup,
    downloadModel: (_, caller) => speech.download(caller),
    removeModel: (_, caller) => speech.remove(caller),
    microphone: async () => ({ state: (await microphone('read')).state }),
    allowMicrophone: async ({ action }) => ({
      value: await microphone(action),
      changeSeq: feed.head(),
    }),
  } satisfies ContextService<'voice'>;
}
