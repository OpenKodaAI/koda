import * as z from 'zod';
import { idSchema } from '../schemas/ids';
import { EffortLevelSchema, PermissionModeSchema } from './common';
import { ModelIdSchema } from './model';
import { RunViewSchema, SessionViewSchema, SyncStateSchema } from './session';

/**
 * Conversations (L06 §2.1, §4.3, §5.10, §9), M1 subset. The view carries the columns of the M1
 * migration `20261214000500_engine_conversations`; `taskId` (M7), `automationId` (M7),
 * `hostId` (M10), the active session (M3) and `external_thread_key` (M3) join
 * their owner milestones, compatibly. Timestamps are stored as ms and exposed as ISO-8601 (L00 §4.1).
 */

const IsoTime = z.iso.datetime();

export const ConversationIdSchema = idSchema('cnv');
const AgentId = idSchema('agt');
const MessageId = idSchema('msg');

/** L06 §2.1 `kind`. Only `dm` can be created through the RPC in M1 (`conversation.kind_unsupported`). */
export const ConversationKindSchema = z.enum(['dm', 'channel', 'session']);

/** L06 §4.3. A deleted conversation is a tombstone and is never returned. */
export const ConversationStatusSchema = z.enum(['active', 'finished', 'archived']);

/** L06 §2.1 `title_source`: `derived` = the dm's agent name, `auto` = generated title (M3). */
export const TitleSourceSchema = z.enum(['user', 'auto', 'derived']);

/** L06 §2.1 `origin`. Only internal callers set anything but `user` (port, not RPC). */
export const ConversationOriginSchema = z.enum([
  'user',
  'fork',
  'worker',
  'task',
  'automation',
  'routine',
  'bridge',
  'import',
]);

/** L06 §2.1 `queue_state`; always `open` until runs exist (M3). */
export const QueueStateSchema = z.enum(['open', 'paused_after_failure']);

/** Shared with agents (`entities/common.ts`); re-exported for existing imports. */
export {
  EffortLevelSchema,
  PERMISSION_MODES,
  PermissionModeSchema,
  permissionModeRank,
  type EffortLevel,
  type PermissionMode,
} from './common';

/** L04 §2.3 model id; defined with the other model types (`entities/model.ts`), re-exported here. */
export { ModelIdSchema } from './model';

/**
 * L06 §2.1 `auto_compact` with L07 §5.4 semantics: `inherit` (the agent's), `auto`, `off`, or a
 * threshold 0.50–0.95 in steps of 0.05 (stored as the text `0.50`…`0.95`).
 */
export const AutoCompactThresholdSchema = z
  .number()
  .min(0.5)
  .max(0.95)
  .refine((v) => Math.abs(v * 20 - Math.round(v * 20)) < 1e-9, 'threshold step is 0.05');
export const AutoCompactSchema = z.union([
  z.enum(['inherit', 'auto', 'off']),
  AutoCompactThresholdSchema,
]);

export const CONVERSATION_LIMITS = {
  /** L06 §2.1. */
  titleMax: 120,
  /** L06 §2.1 / §5.10. */
  previewMax: 140,
  /** Not set by L06; the sidebar shows it beside the title (see the M1 contract report). */
  tagMax: 64,
  /** L19 §2.1: at most 12 members. */
  maxMembers: 12,
} as const;

export const ConversationTitleSchema = z.string().trim().min(1).max(CONVERSATION_LIMITS.titleMax);
export const ConversationTagSchema = z.string().trim().min(1).max(CONVERSATION_LIMITS.tagMax);

/** L06 §2.1 row as the contract returns it (M1 columns). */
export const ConversationSchema = z.object({
  id: ConversationIdSchema,
  worktreeId: idSchema('wtr').optional(),
  /** Where its runs work; absent on this computer (L24b §5.5). */
  hostId: idSchema('hst').optional(),
  notEnforced: SessionViewSchema.shape.notEnforced.optional(),
  /** The session of the conversation is the copy of one on a host (L24b §5.24). */
  mirror: z.object({ hostId: idSchema('hst'), syncState: SyncStateSchema }).optional(),
  kind: ConversationKindSchema,
  title: z.string().max(CONVERSATION_LIMITS.titleMax),
  titleSource: TitleSourceSchema,
  tag: z.string().max(CONVERSATION_LIMITS.tagMax).nullable(),
  /**
   * Members, lead first. `conversation_members` is L19's (M7); in M1 a dm's only member is its
   * `leadAgentId` (breakdown §2.4), so this is `[leadAgentId]` or `[]`.
   */
  agentIds: z.array(AgentId).max(CONVERSATION_LIMITS.maxMembers),
  leadAgentId: AgentId.nullable(),
  origin: ConversationOriginSchema,
  parentConversationId: ConversationIdSchema.nullable(),
  hidden: z.boolean(),
  /** Composer overrides; null = the lead agent's (L06 §2.1). */
  modelId: ModelIdSchema.nullable(),
  providerConnectionId: idSchema('prv').nullable(),
  effort: EffortLevelSchema.nullable(),
  permissionMode: PermissionModeSchema.nullable(),
  autoCompact: AutoCompactSchema,
  status: ConversationStatusSchema,
  finishedAt: IsoTime.nullable(),
  archivedAt: IsoTime.nullable(),
  pinned: z.boolean(),
  /** Notifications only (L25). */
  muted: z.boolean(),
  queueState: QueueStateSchema,
  /** Projection (L06 §5.10); `''` until the first message (M3). */
  preview: z.string().max(CONVERSATION_LIMITS.previewMax),
  lastMessageId: MessageId.nullable(),
  lastMessageAt: IsoTime.nullable(),
  /** `unread_count` (L06 §5.10). 0 without messages, except the `markUnread` override (≥ 1). */
  unread: z.number().int().min(0),
  /** Row revision for `expectedRev` on updates (L01 §5.6); starts at 1. */
  rev: z.number().int().min(1),
  createdAt: IsoTime,
  updatedAt: IsoTime,
});

/** `conversations.get`: the conversation and its non-terminal runs (L06 §3.1; `RunView` from M3). */
export const ConversationDetailSchema = z.object({
  conversation: ConversationSchema,
  runs: z.array(RunViewSchema),
});

/** `{ unread }` of `markRead` / `markUnread` (L06 §3.2). */
export const UnreadSchema = z.object({ unread: z.number().int().min(0) });

export type ConversationKind = z.infer<typeof ConversationKindSchema>;
export type ConversationStatus = z.infer<typeof ConversationStatusSchema>;
export type ConversationOrigin = z.infer<typeof ConversationOriginSchema>;
export type TitleSource = z.infer<typeof TitleSourceSchema>;
export type QueueState = z.infer<typeof QueueStateSchema>;
export type AutoCompact = z.infer<typeof AutoCompactSchema>;
export type Conversation = z.infer<typeof ConversationSchema>;
export type ConversationDetail = z.infer<typeof ConversationDetailSchema>;
