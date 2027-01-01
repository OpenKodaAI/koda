import { ModelIdSchema as TranscriptionModel } from '../entities/model';
import { eventIterator, oc } from '@orpc/contract';
import * as z from 'zod';
import { ConversationIdSchema } from '../entities/conversation';
import {
  MessageSchema,
  MessageSearchHitSchema,
  MessagesPageSchema,
  ReactionSchema,
  SessionCursorSchema,
} from '../entities/message';
import { SessionStreamItemSchema } from '../entities/session-events';
import {
  MessageIdSchema,
  RunIdSchema,
  SessionIdSchema,
  SessionViewSchema,
} from '../entities/session';
import { WaveformSchema } from '../schemas/waveform';
import { idSchema } from '../schemas/ids';
import {
  CursorSchema,
  OkSchema,
  StreamIdSchema,
  commandInput,
  commandResult,
  page,
} from './common';

/**
 * `messages.*` and `sessions.*` of L06 §3.1–§3.3 (M3). Error codes are named per procedure; every
 * procedure may also fail with the L01 transport codes. Metadata: `sessions-meta.ts`.
 */

export const MESSAGE_PAGE = { default: 50, max: 100, aroundMax: 50 } as const;
export const SEND_LIMITS = { textMax: 100_000, uploadsMax: 10, bringInMax: 10 } as const;

const Count = z.number().int().min(0);

/** `messages.list` — errors: `conversation.not_found`, `session.not_found`. */
export const ListMessagesInputSchema = z.strictObject({
  conversationId: ConversationIdSchema,
  sessionId: SessionIdSchema.optional(),
  /** Exclusive upper bound on `ord`: the page's `nextCursor`. */
  before: Count.optional(),
  limit: z.number().int().min(1).max(MESSAGE_PAGE.max).default(MESSAGE_PAGE.default),
});
export const list = oc.input(ListMessagesInputSchema).output(MessagesPageSchema);

/** `messages.around` (deep link to one message) — errors: `message.not_found`. */
export const around = oc
  .input(
    z.strictObject({
      conversationId: ConversationIdSchema,
      messageId: MessageIdSchema,
      before: z.number().int().min(0).max(MESSAGE_PAGE.aroundMax).default(20),
      after: z.number().int().min(0).max(MESSAGE_PAGE.aroundMax).default(20),
    }),
  )
  .output(MessagesPageSchema);

/** `messages.search` (FTS of L25) — errors: none. */
export const search = oc
  .input(
    z.strictObject({
      conversationId: ConversationIdSchema,
      q: z.string().min(1).max(200),
      cursor: CursorSchema.optional(),
    }),
  )
  .output(page(MessageSearchHitSchema, 100));

/** `messages.versions` (retry variants, L06 §5.7) — errors: `message.not_found`. */
export const versions = oc
  .input(z.strictObject({ messageId: MessageIdSchema }))
  .output(z.array(MessageSchema).max(50));

/** `messages.react` — errors: `message.not_found`. */
export const react = oc
  .input(
    commandInput({ messageId: MessageIdSchema, emoji: z.string().min(1).max(32), on: z.boolean() }),
  )
  .output(commandResult(z.array(ReactionSchema).max(50)));

/** `messages.delete` — errors: `message.not_found`, `message.not_deletable`. */
export const remove = oc
  .input(commandInput({ messageId: MessageIdSchema }))
  .output(commandResult(OkSchema));

/** `sessions.list` — errors: `conversation.not_found`. */
export const listSessions = oc
  .input(z.strictObject({ conversationId: ConversationIdSchema }))
  .output(z.array(SessionViewSchema).max(1_000));

/** L06 §3.2 `sessions.send` `disposition` (L06 wins over the breakdown's `outcome`; R107). */
export const SendDispositionSchema = z.enum(['started', 'queued', 'steered', 'queued_no_steer']);

function attachedOnce(ids: string[], entries?: { uploadId: string }[]) {
  const chosen = entries?.map((t) => t.uploadId) ?? [];
  return chosen.length === new Set(chosen).size && chosen.every((id) => ids.includes(id));
}

/**
 * `sessions.send`. Each receipt is claimed once by this message (L14). Errors:
 * `conversation.not_found`, `conversation.read_only`, `message.empty`, `upload.not_found`,
 * `queue.full`, `agent.archived`, `agent.no_lead`, `agent.no_model`, `guardrail.killed`.
 */
export const SendInputSchema = commandInput({
  conversationId: ConversationIdSchema,
  text: z.string().max(SEND_LIMITS.textMax),
  uploadIds: z.array(idSchema('upl')).max(SEND_LIMITS.uploadsMax).default([]),
  waveforms: z
    .array(z.strictObject({ uploadId: idSchema('upl'), waveform: WaveformSchema }))
    .max(SEND_LIMITS.uploadsMax)
    .optional(),
  transcriptions: z
    .array(z.strictObject({ uploadId: idSchema('upl'), modelId: TranscriptionModel }))
    .max(SEND_LIMITS.uploadsMax)
    .optional(),
  replyToId: MessageIdSchema.optional(),
  bringIn: z.array(idSchema('agt')).max(SEND_LIMITS.bringInMax).optional(),
  delivery: z.enum(['queue', 'steer']),
})
  .refine(({ uploadIds, waveforms }) => attachedOnce(uploadIds, waveforms), {
    path: ['waveforms'],
    message: 'Each waveform must refer to one attached upload.',
  })
  .refine(({ uploadIds, transcriptions }) => attachedOnce(uploadIds, transcriptions), {
    path: ['transcriptions'],
    message: 'Each choice must refer to one attached upload.',
  });
export type SendInput = z.infer<typeof SendInputSchema>;

export const send = oc.input(SendInputSchema).output(
  commandResult(
    z.object({
      messageId: MessageIdSchema,
      runId: RunIdSchema,
      disposition: SendDispositionSchema,
    }),
  ),
);

/** `sessions.clear` (`/clear`) — errors: `conversation.not_found`, `conversation.busy`. */
export const clear = oc
  .input(commandInput({ conversationId: ConversationIdSchema }))
  .output(commandResult(z.object({ sessionId: SessionIdSchema })));

/**
 * `sessions.rewind` — errors: `rewind.invalid_point`, `rewind.no_checkpoint`, `rewind.conflict`,
 * `conversation.busy`, `conversation.read_only`.
 */
export const RewindInputSchema = commandInput({
  conversationId: ConversationIdSchema,
  toMessageId: MessageIdSchema,
  files: z.enum(['restore', 'keep']),
  force: z.boolean().optional(),
  expectedConflictDigest: z
    .string()
    .regex(/^[a-f0-9]{64}$/)
    .optional(),
});
export type RewindInput = z.infer<typeof RewindInputSchema>;

export const rewind = oc.input(RewindInputSchema).output(
  commandResult(
    z.object({
      sessionId: SessionIdSchema,
      restoredPaths: z.array(z.string().max(4_096)).max(10_000),
      /** Files no checkpoint of the range holds. The restore left them as they are (R4068). */
      skippedPaths: z.array(z.string().max(4_096)).max(10_000),
      composerText: z.string().max(SEND_LIMITS.textMax),
    }),
  ),
);

/** `sessions.rebuildProjection` (local-only maintenance) — errors: `session.not_found`. */
export const rebuildProjection = oc
  .input(commandInput({ sessionId: SessionIdSchema.optional() }))
  .output(commandResult(z.object({ rebuilt: Count })));

/** `sessions.events` (L06 §3.3, §5.2) — errors: `conversation.not_found`. */
export const events = oc
  .input(
    z.strictObject({
      conversationId: ConversationIdSchema,
      after: SessionCursorSchema.optional(),
      streamId: StreamIdSchema.optional(),
    }),
  )
  .output(eventIterator(SessionStreamItemSchema));

export const sessionsContract = {
  messages: { list, around, search, versions, react, delete: remove },
  sessions: { list: listSessions, send, clear, rewind, rebuildProjection, events },
};
