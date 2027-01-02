import * as z from 'zod';
import {
  INBOX_DETAIL_MAX,
  INBOX_SOURCE_MAX,
  InboxKindSchema,
  InboxVariantSchema,
} from '@koda/contracts/entities/inbox';
import { InAppRouteSchema } from '@koda/contracts/entities/search';
import { idSchema } from '@koda/contracts/schemas/ids';
import { MessageParamsSchema } from '@koda/contracts/schemas/error';

/**
 * What a producer hands the inbox (L25 §2.2). Title and body are message keys with params, never
 * sentences (L00 §4.5, L25 AC 17): a key is dotted lower-case words with no spaces. `bodyText` is
 * model output (≤ 280 chars) shown as is; `detail` must already be redacted (L25 §7).
 */

/** A message key: `inbox.run_failed`, `inbox.run_held.usage-limit`, `notify.many`. */
export const MessageKeySchema = z
  .string()
  .max(200)
  .regex(/^[a-z][a-z0-9_-]*(\.[a-z0-9_-]+)+$/, 'expected a message key');

export const BODY_TEXT_MAX = 280;

export const NewInboxItemSchema = z.strictObject({
  kind: InboxKindSchema,
  variant: InboxVariantSchema.optional(),
  titleKey: MessageKeySchema,
  titleParams: MessageParamsSchema.optional(),
  bodyKey: MessageKeySchema.optional(),
  bodyParams: MessageParamsSchema.optional(),
  bodyText: z.string().max(BODY_TEXT_MAX).optional(),
  detail: z.string().max(INBOX_DETAIL_MAX).optional(),
  agentId: idSchema('agt').optional(),
  href: InAppRouteSchema,
  source: z.string().max(INBOX_SOURCE_MAX).optional(),
  approvalId: z.string().max(64).optional(),
  needsYouKey: z.string().max(128).optional(),
  coalesceKey: z.string().max(256).optional(),
  /** How many things it stands for. Absent: one more than the item it joins. */
  count: z.number().int().min(1).optional(),
  /** Latest `events.seq` the item reflects (L18). */
  eventSeq: z.number().int().min(0),
  conversationId: idSchema('cnv').optional(),
  messageId: idSchema('msg').optional(),
  taskId: idSchema('tsk').optional(),
  automationId: idSchema('aut').optional(),
  runId: idSchema('run').optional(),
  /** Event time (UTC ms); defaults to now. */
  at: z.number().int().min(0).optional(),
});

export type NewInboxItem = z.input<typeof NewInboxItemSchema>;
