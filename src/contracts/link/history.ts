import * as z from 'zod';
import { MessageBlockSchema } from '../entities/message-blocks';
import { ConversationNoticeSchema, MessageAuthorSchema } from '../entities/message';
import { MessageIdSchema } from '../entities/session';
import { Count, LinkFileSchema, MESSAGE_FILES } from './shared';

/**
 * What a new session of a host starts from: the messages that its model may see (L24b §5.15,
 * §5.16). It is a blob of its own, because a history is larger than a bundle may be. The host
 * keeps the messages apart from the new session, so none of them comes back (R4881).
 */
export const HistoryMessageSchema = z.strictObject({
  id: MessageIdSchema,
  ord: Count,
  author: MessageAuthorSchema,
  blocks: z.array(MessageBlockSchema).max(200),
  replyToId: MessageIdSchema.optional(),
  notice: ConversationNoticeSchema.optional(),
  files: z.array(LinkFileSchema).max(MESSAGE_FILES).optional(),
});

export const HistorySeedV1Schema = z.strictObject({
  v: z.literal(1),
  messages: z.array(HistoryMessageSchema).max(100_000),
});

export type HistorySeedV1 = z.infer<typeof HistorySeedV1Schema>;
