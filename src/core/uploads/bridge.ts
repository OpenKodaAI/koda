import * as z from 'zod';
import type { UploadRef } from '@koda/contracts/entities/uploads';
import { KodaError } from '../kernel';
import type { SpaceReservation } from '../storage';
import { messageLocation } from './attachment-store';
import { bridgeCaller, downloadFile, reason, validateName } from './bridge-intake';
import type { BridgeAttachments, BridgeFile, BridgeIntake, InboundFiles } from './bridge-ports';
import type { Intake } from './intake';
import { FILE_BYTES, MAX_AUDIO_BYTES, MESSAGE_BYTES } from './media-schema';
import type { Attachments, BlobStreams } from './ports';
import type { UploadResources } from './resources';
import { readBlob } from './source';
import { audioAllowed } from './transcripts';
import type { VoiceProvider } from './voice-ports';

export type Untrusted = (text: string, source: string) => string;

function bound(deps: UploadResources, input: InboundFiles) {
  if (input.signal?.aborted) throw new KodaError('rpc.cancelled');
  const valid = deps.db.conn
    .prepare("SELECT 1 FROM conversations WHERE id=? AND origin='bridge' AND lead_agent_id=?")
    .get(input.conversationId, input.agentId);
  if (!valid) throw new KodaError('blob.forbidden');
}

function admissible(file: BridgeFile, files: UploadRef[]) {
  const size = files.reduce((sum, entry) => sum + entry.sizeBytes, 0);
  if (
    files.length >= 10 ||
    !Number.isSafeInteger(file.size) ||
    file.size < 0 ||
    file.size > FILE_BYTES ||
    size + file.size > MESSAGE_BYTES
  )
    throw new KodaError('upload.too_large');
}

export function createBridge(
  deps: UploadResources,
  intake: Intake,
  attachments: Attachments,
  streams: BlobStreams,
  provider: VoiceProvider,
  untrusted: Untrusted,
): BridgeAttachments {
  function selected(input: InboundFiles) {
    const choice = input.voiceChoice();
    if (
      !choice ||
      !Number.isSafeInteger(choice.acknowledgedAt) ||
      choice.acknowledgedAt < 0 ||
      choice.acknowledgedAt > deps.clock.now()
    )
      return;
    if (provider.paths(input.agentId).transcription === choice.modelId && input.budgetAllows())
      return choice.modelId;
  }
  async function transcript(input: InboundFiles, upload: UploadRef) {
    if (!upload.mime.startsWith('audio/') || !audioAllowed(upload)) return;
    const modelId = selected(input);
    if (!modelId) return;
    const audio = await readBlob(deps, upload.blobId, MAX_AUDIO_BYTES);
    bound(deps, input);
    if (selected(input) !== modelId) return;
    const text = await provider.transcribe({
      modelId,
      principal: 'system',
      agentId: input.agentId,
      conversationId: input.conversationId,
      signal: input.signal,
      purpose: 'transcription',
      audio,
      mime: upload.mime,
    });
    return untrusted(z.string().max(65536).parse(text), 'bridge.voice');
  }
  async function receiveOne(
    input: InboundFiles,
    file: BridgeFile,
    result: BridgeIntake,
    holds: SpaceReservation[],
  ) {
    let name = 'attachment';
    let upload: UploadRef;
    try {
      name = validateName(file.name);
      admissible(file, result.uploads);
      bound(deps, input);
      const hold = deps.quota.reserve(input.agentId, file.size);
      try {
        upload = await downloadFile(intake, file, name, input.signal);
      } catch (error) {
        hold.release();
        throw error;
      }
      holds.push(hold);
      result.uploads.push(upload);
    } catch (error) {
      result.notices.push({ name, key: reason(error) });
      return;
    }
    if (file.voice) {
      const text = await transcript(input, upload).catch(() => undefined);
      if (text) result.transcripts.push(text);
      else result.notices.push({ name, key: 'bridge.voice_not_transcribed' });
    }
  }
  return {
    async receive(input) {
      bound(deps, input);
      const result: BridgeIntake = { uploads: [], notices: [], transcripts: [] };
      const holds: SpaceReservation[] = [];
      await deps.quota.ensureMeasured(input.agentId);
      try {
        for (const file of input.files) await receiveOne(input, file, result, holds);
        return deps.db.write((tx) => {
          bound(deps, input);
          const id = input.createMessage(tx, result);
          const owner = messageLocation(deps, id);
          if (
            !owner.bridge ||
            owner.conversationId !== input.conversationId ||
            owner.agentId !== input.agentId
          )
            throw new KodaError('blob.forbidden');
          attachments.attach(tx, 'system', id, result.uploads);
          return id;
        });
      } catch (error) {
        for (const { uploadId } of result.uploads)
          await intake.uploads.cancel({ uploadId }, bridgeCaller);
        throw error;
      } finally {
        for (const hold of holds) hold.release();
      }
    },
    async send({ blobId, maxBytes, createdInRun, approved, send }) {
      const info = deps.blobs.info(blobId);
      if (info?.status !== 'ok' || !info.refs) throw new KodaError('blob.not_found');
      if (!Number.isSafeInteger(maxBytes) || info.sizeBytes > maxBytes)
        throw new KodaError('upload.too_large');
      if (!createdInRun(blobId) && !(await approved(blobId))) throw new KodaError('blob.forbidden');
      const stream = streams.getStream(blobId);
      try {
        await send(stream);
      } finally {
        stream.destroy();
      }
    },
  };
}
