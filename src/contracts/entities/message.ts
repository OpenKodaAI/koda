import { UploadFlagsSchema } from './uploads';
import { BlobIdSchema } from './storage';
import * as z from 'zod';
import { idSchema } from '../schemas/ids';
import { MessageBlockSchema } from './message-blocks';
import { MessageIdSchema, RunIdSchema, SessionIdSchema } from './session';

/**
 * Stored messages (L06 §2.5, §3.1 `messages.*`) as they cross the contract. The view type is
 * `views/chat.ts` `Message` (the view mapper converts; `m3-entities.test.ts` covers the shape).
 * L14 attachments. Older transcripts need not have metadata from the M4 upload service.
 */

const IsoTime = z.iso.datetime();
const Count = z.number().int().min(0);

export const MessageAuthorSchema = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('user') }),
  z.object({ kind: z.literal('agent'), agentId: idSchema('agt') }),
  z.object({ kind: z.literal('system') }),
]);

/** L06 §2.5 `messages.status`. */
export const MessageStatusSchema = z.enum([
  'streaming',
  'complete',
  'stopped',
  'failed',
  'superseded',
  'deleted',
]);
export const MessageBranchSchema = z.enum(['current', 'rewound']);

export const ReactionSchema = z.object({
  emoji: z.string().min(1).max(32),
  count: Count,
  mine: z.boolean(),
});

/**
 * `ConversationNotice` (views/chat.ts). M3 adds the run notices of L06 §3.4 "Notice messages" as
 * `{ kind: 'run', key, params? }`: the key is translated by the renderer.
 */
export const ConversationNoticeSchema = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('agent-joined'), agentId: idSchema('agt') }),
  z.object({
    kind: z.literal('run'),
    compactionId: idSchema('cmp').optional(),
    key: z.string().min(1).max(200),
    params: z.record(z.string().max(64), z.union([z.string().max(512), z.number()])).optional(),
  }),
]);

export const MessageAttachmentSchema = z.object({
  name: z.string().max(512),
  sizeBytes: Count,
  mime: z.string().max(128),
  url: z.string().max(2_048).optional(),
  width: Count.optional(),
  height: Count.optional(),
  blobId: BlobIdSchema.optional(),
  durationMs: Count.optional(),
  pageCount: Count.optional(),
  flags: UploadFlagsSchema.optional(),
});

/**
 * A message that the host of its conversation has not shown so far (L24b §5.25): on its way,
 * waiting for the host, or refused by it with a code. The run is the one it starts.
 */
export const MessagePendingSchema = z.object({
  state: z.enum(['sending', 'waiting', 'failed']),
  hostId: idSchema('hst'),
  runId: RunIdSchema,
  code: z.string().max(128).optional(),
});

export const MessageSchema = z.object({
  id: MessageIdSchema,
  conversationId: idSchema('cnv'),
  sessionId: SessionIdSchema.optional(),
  author: MessageAuthorSchema,
  createdAt: IsoTime,
  blocks: z.array(MessageBlockSchema).max(200),
  streaming: z.boolean().optional(),
  reactions: z.array(ReactionSchema).max(50).optional(),
  replyToId: MessageIdSchema.optional(),
  attachments: z.array(MessageAttachmentSchema).max(10).optional(),
  notice: ConversationNoticeSchema.optional(),
  status: MessageStatusSchema.optional(),
  versionOf: MessageIdSchema.optional(),
  branch: MessageBranchSchema.optional(),
  pending: MessagePendingSchema.optional(),
});

/** The read point of a page (L06 §5.2): `sessions.events` resumes with `after: asOf`. */
export const SessionCursorSchema = z.object({ sessionId: SessionIdSchema, seq: Count });

/** `messages.list` / `messages.around` output (L06 §3.1). `nextCursor` is an `ord` or null. */
export const MessagesPageSchema = z.object({
  items: z.array(MessageSchema).max(200),
  nextCursor: Count.nullable(),
  asOf: SessionCursorSchema,
});

/** One `messages.search` hit (L06 §3.1, FTS from L25). `ranges` are [start, end) in `snippet`. */
export const MessageSearchHitSchema = z.object({
  messageId: MessageIdSchema,
  ord: Count,
  author: MessageAuthorSchema,
  snippet: z.string().max(512),
  ranges: z.array(z.tuple([Count, Count])).max(32),
});

export type MessageAuthor = z.infer<typeof MessageAuthorSchema>;
export type MessagePending = z.infer<typeof MessagePendingSchema>;
export type MessageStatus = z.infer<typeof MessageStatusSchema>;
export type MessageEntity = z.infer<typeof MessageSchema>;
export type MessagesPage = z.infer<typeof MessagesPageSchema>;
export type SessionCursor = z.infer<typeof SessionCursorSchema>;
export type MessageSearchHit = z.infer<typeof MessageSearchHitSchema>;
