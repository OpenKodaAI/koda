import * as z from 'zod';
import { idSchema } from '../schemas/ids';
import { TextSchema } from '../text';
import { ApprovalAnswerSchema } from './approval';
import { InAppRouteSchema } from './search';

/**
 * The inbox (L25 §2.2, §3.1, §9). Items arrive from domain events. `decision` carries the options
 * of the approval behind an item (L09) and `actions` what else can be done with it (§5.2.1).
 */

/** `inbox_items.kind` (L25 §2.2); `notice` is new in L25 (§9). */
export const INBOX_KINDS = [
  'decision',
  'mention',
  'finished',
  'failed',
  'automation',
  'review',
  'notice',
] as const;
export const InboxKindSchema = z.enum(INBOX_KINDS);

/** `inbox_items.variant`: selects the item's actions (L25 §5.2.1, §11). */
export const INBOX_VARIANTS = [
  'approval-expired',
  'budget',
  'run-failed',
  'interrupted',
  'held',
  'external-runtime',
  'task-push',
  'deferred-write',
  'deferred-worker',
] as const;
export const InboxVariantSchema = z.enum(INBOX_VARIANTS);

/** `inbox.list` and `inbox.markAllRead` filters (L25 §3.1, §5.4). */
export const InboxFilterSchema = z.enum(['all', 'needs-you', 'mentions', 'finished', 'failed']);

/** `inbox_items.detail` limit (L25 §2.2). */
export const INBOX_DETAIL_MAX = 4_000;
/** `inbox_items.source`: `#launch`, `acme/web #412`, `KODA-41`, an automation name. */
export const INBOX_SOURCE_MAX = 300;

/** L25 §5.2.1. Each id stands for one command of its owner, or for a route (`open`, `review`). */
export const INBOX_ACTION_IDS = [
  'open',
  'open-budgets',
  'review',
  'retry',
  'continue-without',
  'resume',
  'stop',
  'send-all',
  'discard-all',
  'apply',
  'discard',
  'run-now',
] as const;
export const InboxActionSchema = z.strictObject({
  id: z.enum(INBOX_ACTION_IDS),
  labelKey: z.string().min(1).max(200),
});

/**
 * Answered with `approvals.answer`, never here. Only an item whose approval waits or was answered
 * has it: a form has no approval, and one that expired or was withdrawn takes no answer.
 */
export const InboxDecisionSchema = z.strictObject({
  approvalId: idSchema('apr'),
  /** Empty for a client that may not answer it (AC 25). */
  options: z.array(ApprovalAnswerSchema).max(5),
  /** Set once it was answered anywhere. */
  resolvedOptionId: ApprovalAnswerSchema.optional(),
});

/**
 * `InboxItem` (L25 §9). `title` comes from `title_key`/`title_params`; `body` is `body_key` with
 * its params, or `body_text` (model output, ≤ 280 chars) as `{ raw }`, or null when neither is set.
 * `read` is `read_at` set; `snoozedUntil` is present only while the item is snoozed.
 */
export const InboxItemSchema = z.object({
  id: idSchema('inb'),
  kind: InboxKindSchema,
  variant: InboxVariantSchema.optional(),
  title: TextSchema,
  body: TextSchema.nullable(),
  /** Decision details, a summary or an error log, already redacted (L25 §7). */
  detail: z.string().max(INBOX_DETAIL_MAX).optional(),
  agentId: idSchema('agt').optional(),
  href: InAppRouteSchema,
  source: z.string().max(INBOX_SOURCE_MAX).optional(),
  /** Occurrences coalesced into this item (§5.5). */
  count: z.number().int().min(1),
  /** Latest occurrence. */
  at: z.iso.datetime(),
  read: z.boolean(),
  snoozedUntil: z.iso.datetime().optional(),
  decision: InboxDecisionSchema.optional(),
  /** What the commands of its actions take (§5.2.1). */
  runId: idSchema('run').optional(),
  messageId: idSchema('msg').optional(),
  approvalId: idSchema('apr').optional(),
  taskId: idSchema('tsk').optional(),
  /** The call of a host that waits for a decision (`hosts.resolveDeferred`). */
  deferred: z
    .strictObject({ hostId: idSchema('hst'), callId: z.string().min(1).max(64) })
    .optional(),
  actions: z.array(InboxActionSchema).max(4).optional(),
});

/** `inbox.counts` (L25 §3.1, §5.7): unread, unsnoozed items per filter. */
export const InboxCountsSchema = z.object({
  all: z.number().int().min(0),
  needsYou: z.number().int().min(0),
  mentions: z.number().int().min(0),
  finished: z.number().int().min(0),
  failed: z.number().int().min(0),
});

export type InboxKind = z.infer<typeof InboxKindSchema>;
export type InboxVariant = z.infer<typeof InboxVariantSchema>;
export type InboxFilter = z.infer<typeof InboxFilterSchema>;
export type InboxAction = z.infer<typeof InboxActionSchema>;
export type InboxDecision = z.infer<typeof InboxDecisionSchema>;
export type InboxItem = z.infer<typeof InboxItemSchema>;
export type InboxCounts = z.infer<typeof InboxCountsSchema>;

/** L25 §2.4 `needs_you.reason` (§5.13), pulled into M3 with the projection (Q5). */
export const NEEDS_YOU_REASONS = [
  'approval',
  'input',
  'expired',
  'budget',
  'credentials',
  'runtime',
  'storage',
  'usage',
  'unknown',
  'interrupted',
  'push',
  'deferred',
] as const;
export const NeedsYouReasonSchema = z.enum(NEEDS_YOU_REASONS);

/**
 * One `needs_you` row (L25 §2.4, `needsYou.list`). `key` is `run:<id>`, `apr:<id>`, `push:<id>`
 * or `home:<id>`; M3 produces only `run:` and `apr:` keys (push and home are M7/M10).
 */
export const NeedsYouItemSchema = z.object({
  key: z.string().regex(/^(run|apr|push|home):[A-Za-z0-9_]{1,64}$/),
  reason: NeedsYouReasonSchema,
  runId: idSchema('run').nullable(),
  approvalId: idSchema('apr').nullable(),
  agentId: idSchema('agt').nullable(),
  conversationId: idSchema('cnv').nullable(),
  taskId: z.string().max(64).nullable(),
  inboxItemId: idSchema('inb').nullable(),
  title: TextSchema,
  href: InAppRouteSchema,
  pendingSince: z.iso.datetime(),
  expiresAt: z.iso.datetime().nullable(),
});

/** `needsYou.count` (L25 §3.1). */
export const NeedsYouCountSchema = z.object({
  count: z.number().int().min(0),
  oldestPendingSince: z.iso.datetime().optional(),
});

export type NeedsYouReason = z.infer<typeof NeedsYouReasonSchema>;
export type NeedsYouItem = z.infer<typeof NeedsYouItemSchema>;
export type NeedsYouCount = z.infer<typeof NeedsYouCountSchema>;

/** The notification switches of the settings (`notifications.*`, L25 §5.8). */
export const NotificationKindSchema = z.enum(['needsYou', 'finished', 'failed', 'mentions']);

/** What a window shows and when it was last used (L25 §5.10). Main and dev attach send it. */
export const PresenceSchema = z.strictObject({
  windowId: z.string().min(1).max(64),
  focused: z.boolean(),
  /** The route on screen, null while the window is hidden. */
  visibleRoute: z.string().max(512).nullable(),
  lastInputAt: z.iso.datetime(),
});

export type NotificationKind = z.infer<typeof NotificationKindSchema>;
export type Presence = z.infer<typeof PresenceSchema>;
