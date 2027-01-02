import { oc } from '@orpc/contract';
import * as z from 'zod';
import { WaveformSchema } from '../schemas/waveform';
import { idSchema } from '../schemas/ids';
import { PathGrantSchema } from '../schemas/path-grant';
import { BlobIdSchema } from '../entities/storage';
import { AudioBlockSchema } from '../entities/message-blocks';
import { UserSchema } from '../entities/profile';
import {
  BlobUrlSchema,
  CHUNK_BYTES,
  READ_BYTES,
  UploadIdSchema as uploadId,
  UploadRefSchema as upload,
  Sha256Schema as sha256,
} from '../entities/uploads';
import {
  DictationRouteSchema,
  MicrophoneActionSchema,
  MicrophoneAnswerSchema,
  MicrophoneStateSchema,
  VoiceSetupSchema,
} from '../entities/voice';
import { commandInput, commandResult, OkResultSchema } from './common';

const count = z.int().nonnegative();
const blob = {
  blobId: BlobIdSchema,
  derivative: z.enum(['display-image', 'thumbnail']).optional(),
};
// Both transports carry JSON. Limit the encoded length before decoding a chunk in the Core.
function encoded(limit: number) {
  return z
    .base64()
    .max(4 * Math.ceil(limit / 3))
    .refine((value) => {
      const padding = value.endsWith('==') ? 2 : value.endsWith('=') ? 1 : 0;
      return (value.length / 4) * 3 - padding <= limit;
    });
}
export const uploadsContract = {
  fromPaths: oc
    .input(commandInput({ grants: z.array(PathGrantSchema).min(1).max(200) }))
    .output(commandResult(z.array(upload).max(200))),
  begin: oc
    .input(
      commandInput({
        name: upload.shape.name,
        size: count,
        sha256: sha256.optional(),
        meta: z.strictObject({ waveform: WaveformSchema }).optional(),
      }),
    )
    .output(
      commandResult(
        z.strictObject({
          uploadId,
          chunkBytes: z.literal(CHUNK_BYTES),
        }),
      ),
    ),
  append: oc
    .input(commandInput({ uploadId, offset: count, bytes: encoded(CHUNK_BYTES).min(4) }))
    .output(commandResult(z.strictObject({ received: count }))),
  commit: oc.input(commandInput({ uploadId, sha256 })).output(commandResult(upload)),
  cancel: oc.input(commandInput({ uploadId })).output(OkResultSchema),
};
export const blobsContract = {
  url: oc.input(z.strictObject(blob)).output(z.strictObject({ url: BlobUrlSchema })),
  read: oc
    .input(z.strictObject({ ...blob, offset: count, length: z.int().min(1).max(READ_BYTES) }))
    .output(
      z.strictObject({
        bytes: encoded(READ_BYTES),
        totalBytes: count,
        mime: upload.shape.mime,
      }),
    ),
};
export const voiceContract = {
  capabilities: oc.input(z.strictObject({ agentId: idSchema('agt').optional() })).output(
    z.strictObject({
      dictation: z.boolean(),
      speech: z.boolean(),
      /** The way that the microphone of the chat takes. Absent while nothing can transcribe. */
      route: DictationRouteSchema.optional(),
      /** The model that transcribes an attached recording. */
      via: z
        .strictObject({ providerId: idSchema('prv'), model: z.string().min(1).max(512) })
        .optional(),
      needs: z
        .array(z.enum(['transcription-model', 'speech-model']))
        .max(2)
        .optional(),
    }),
  ),
  transcribe: oc
    .input(
      commandInput({
        upload,
        agentId: idSchema('agt').optional(),
        language: z.string().min(1).max(64).optional(),
      }),
    )
    .output(commandResult(z.strictObject({ text: z.string(), durationMs: count }))),
  speak: oc
    .input(
      commandInput({
        messageId: idSchema('msg'),
        blockIndex: count.optional(),
        voice: z.string().min(1).max(128).optional(),
      }),
    )
    .output(commandResult(z.strictObject({ audioBlock: AudioBlockSchema }))),
  setup: oc.input(z.strictObject({})).output(VoiceSetupSchema),
  downloadModel: oc.input(commandInput({})).output(OkResultSchema),
  removeModel: oc.input(commandInput({})).output(OkResultSchema),
  microphone: oc.input(z.strictObject({})).output(z.strictObject({ state: MicrophoneStateSchema })),
  allowMicrophone: oc
    .input(commandInput({ action: MicrophoneActionSchema }))
    .output(commandResult(MicrophoneAnswerSchema)),
};
export const setAvatar = oc.input(commandInput({ uploadId })).output(commandResult(UserSchema));
export const pickGrants = oc
  .input(commandInput({ kind: z.enum(['file', 'directory']), multiple: z.boolean().optional() }))
  .output(commandResult(z.strictObject({ grants: z.array(PathGrantSchema).max(200) })));
