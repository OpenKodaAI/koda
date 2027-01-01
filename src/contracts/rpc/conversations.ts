import { oc } from '@orpc/contract';
import * as z from 'zod';
import {
  AutoCompactSchema,
  CONVERSATION_LIMITS,
  ConversationDetailSchema,
  ConversationIdSchema,
  ConversationKindSchema,
  ConversationSchema,
  ConversationStatusSchema,
  ConversationTagSchema,
  ConversationTitleSchema,
  EffortLevelSchema,
  ModelIdSchema,
  PermissionModeSchema,
  UnreadSchema,
  permissionModeRank,
  type PermissionMode,
} from '../entities/conversation';
import { splitModelId } from '../entities/model';
import { defineAccessFor, defineTopics, type ProcedureMeta } from '../procedure-meta';
import { idSchema } from '../schemas/ids';
import { entityTopic } from '../topics';
import { CursorSchema, OkSchema, commandInput, commandResult, page } from './common';

/**
 * `conversations.*`, the M1 subset of L06 §3 (10 procedures). Deferred to M3: `messages.*`,
 * `sessions.*`, `runs.*`, `conversations.fork`, `.switchModel`, `.export`. Error codes in the
 * comments are the L06 ones; every procedure may also fail with the L01 transport codes
 * (`rpc.invalid_input`, `rpc.forbidden`, …).
 */

const AgentId = idSchema('agt');
const ById = { id: ConversationIdSchema };

export const LIST_LIMITS = { default: 50, max: 100 } as const;

/** L06 §3.1 `conversations.list` input. Absent `status`/`kind` = every value; hidden rows need `includeHidden`. */
export const ListInputSchema = z.strictObject({
  status: ConversationStatusSchema.optional(),
  kind: ConversationKindSchema.optional(),
  includeHidden: z.boolean().optional(),
  cursor: CursorSchema.optional(),
  limit: z.number().int().min(1).max(LIST_LIMITS.max).default(LIST_LIMITS.default),
});

/** L06 §3.1 `conversations.list` — errors: none. */
/** One page of `conversations.list`; also `system.boot.sidebar.conversations` (its first page). */
export const ConversationPageSchema = page(ConversationSchema, LIST_LIMITS.max);
export const list = oc.input(ListInputSchema).output(ConversationPageSchema);

/** L06 §3.1 `conversations.get` (`runs` is always `[]` in M1) — errors: `conversation.not_found`. */
export const get = oc.input(z.strictObject(ById)).output(ConversationDetailSchema);

/**
 * L06 §3.2. Only a session can bind to an L20 worktree or work on a host; with both, the worktree has
 * to live on that host. Errors include `conversation.kind_unsupported`, `agent.not_found`,
 * `code.worktree_not_found`, `host.not_found`.
 */
export const CreateInputSchema = commandInput({
  kind: ConversationKindSchema,
  agentIds: z.array(AgentId).min(1).max(CONVERSATION_LIMITS.maxMembers),
  leadAgentId: AgentId.optional(),
  title: ConversationTitleSchema.optional(),
  worktreeId: idSchema('wtr').optional(),
  hostId: idSchema('hst').optional(),
}).refine(
  ({ kind, worktreeId, hostId }) =>
    kind === 'session' || (worktreeId === undefined && hostId === undefined),
);

export const create = oc.input(CreateInputSchema).output(commandResult(ConversationSchema));

/** Fields of `conversations.update`; `null` resets an override to the lead agent's (L06 §2.1). */
const UPDATE_FIELDS = [
  'title',
  'tag',
  'pinned',
  'muted',
  'modelId',
  'providerConnectionId',
  'effort',
  'permissionMode',
  'autoCompact',
] as const;

/**
 * L06 §3.2 `conversations.update`; at least one field. Errors: `conversation.not_found`,
 * `model.unavailable` (L06 §3; thrown once L04 exists, M2), an `autoCompact` outside 0.50–0.95 fails
 * `rpc.invalid_input`.
 */
export const UpdateInputSchema = commandInput({
  ...ById,
  title: ConversationTitleSchema.optional(),
  tag: ConversationTagSchema.nullable().optional(),
  pinned: z.boolean().optional(),
  muted: z.boolean().optional(),
  modelId: ModelIdSchema.nullable().optional(),
  providerConnectionId: idSchema('prv').nullable().optional(),
  effort: EffortLevelSchema.nullable().optional(),
  permissionMode: PermissionModeSchema.nullable().optional(),
  autoCompact: AutoCompactSchema.optional(),
}).refine((input) => UPDATE_FIELDS.some((field) => input[field] !== undefined), {
  message: 'nothing to update',
});

export type UpdateInput = z.infer<typeof UpdateInputSchema>;

export const update = oc.input(UpdateInputSchema).output(commandResult(ConversationSchema));

/**
 * What the owner's `loadForAccess` returns for `conversations.update` (undefined when the
 * conversation does not exist): the mode in force now (the conversation's, else the lead agent's)
 * and the lead agent's mode, which a `permissionMode: null` reset would put in force; and the
 * provider connection of the model in force now and of the lead agent's model (what a `modelId:
 * null` reset puts in force), `null` when there is none or it is unknown.
 */
export interface UpdateAccessRow {
  effectiveMode: PermissionMode;
  inheritedMode: PermissionMode;
  modelConnectionId: string | null;
  inheritedModelConnectionId: string | null;
}

/** The connection the patched model would run on; `undefined` when the patch changes no model. */
function targetConnection(input: UpdateInput, stored: UpdateAccessRow): string | null | undefined {
  if (input.modelId === undefined && input.providerConnectionId === undefined) return undefined;
  if (typeof input.providerConnectionId === 'string') return input.providerConnectionId;
  if (typeof input.modelId === 'string') return splitModelId(input.modelId)?.connectionId ?? null;
  // A reset (null) of either field puts the lead agent's model in force.
  if (input.modelId === null || input.providerConnectionId === null) {
    return stored.inheritedModelConnectionId;
  }
  return stored.modelConnectionId;
}

/**
 * L04 §5.9 crossing of a conversation's model change. The run's credential is the lead agent's
 * (pinned or its connection's default) on either side, so the hop crosses exactly when the
 * connection changes; a side the row cannot name counts as crossing (fails closed).
 */
function modelChangeCrosses(input: UpdateInput, stored: UpdateAccessRow | undefined): boolean {
  if (input.modelId === undefined && input.providerConnectionId === undefined) return false;
  if (!stored) return true;
  const target = targetConnection(input, stored);
  if (target === undefined) return false;
  return (
    target === null || stored.modelConnectionId === null || target !== stored.modelConnectionId
  );
}

/**
 * L06 §3.2 / L09 §3.2: raising `permissionMode` above the mode in force is local-only; narrowing,
 * keeping it, or not touching it stays remote-allowed. Without a stored row a mode change fails
 * closed (local-only). L04 §7: a change of `modelId` or `providerConnectionId` that is a crossing
 * hop from the model in force waits for a `remote_call` approval.
 */
export const updateAccessFor = defineAccessFor<UpdateInput, UpdateAccessRow | undefined>(
  (input, stored) => {
    if (input.permissionMode !== undefined) {
      if (!stored) return 'local-only';
      const target = input.permissionMode ?? stored.inheritedMode;
      if (permissionModeRank(target) > permissionModeRank(stored.effectiveMode)) {
        return 'local-only';
      }
    }
    return modelChangeCrosses(input, stored) ? 'remote-with-approval' : 'remote-allowed';
  },
);

/**
 * L06 §3.2 `markRead`. `upToMessageId` absent = up to the latest message, which also clears a
 * `markUnread` override (M1 has no messages). Errors: `conversation.not_found`.
 */
export const MarkReadInputSchema = commandInput({
  ...ById,
  upToMessageId: idSchema('msg').optional(),
});

export const markRead = oc.input(MarkReadInputSchema).output(commandResult(UnreadSchema));

/** L06 §3.2, §5.10 `markUnread` (count ≥ 1) — errors: `conversation.not_found`. */
export const markUnread = oc.input(commandInput(ById)).output(commandResult(UnreadSchema));

/** `{ id, force? }` of finish / archive / reopen (L06 §3.2, §4.3). */
export const StatusInputSchema = commandInput({ ...ById, force: z.boolean().optional() });

/**
 * L06 §4.3 `finish` (kind `session` or origin `fork`/`worker`) — errors: `conversation.not_found`,
 * `conversation.kind_unsupported` (a dm), `conversation.busy` (M3: needs runs).
 */
export const finish = oc.input(StatusInputSchema).output(commandResult(ConversationSchema));

/** L06 §4.3 `archive` from `active`/`finished` — errors: `conversation.not_found`, `conversation.busy` (M3). */
export const archive = oc.input(StatusInputSchema).output(commandResult(ConversationSchema));

/** L06 §4.3 `reopen` from `finished`/`archived` — errors: `conversation.not_found`. */
export const reopen = oc.input(StatusInputSchema).output(commandResult(ConversationSchema));

/** L06 §4.3 delete: tombstone, purged after 30 days — errors: `conversation.not_found`, `conversation.busy` (M3). */
export const remove = oc.input(commandInput(ById)).output(commandResult(OkSchema));

export const conversationsContract = {
  conversations: {
    list,
    get,
    create,
    update,
    markRead,
    markUnread,
    finish,
    archive,
    reopen,
    delete: remove,
  },
};

const SINCE = '0.2';

/**
 * Metadata of every procedure above (L01 §3.2), keyed by path like `meta.ts`'s `pendingMeta`;
 * the coordinator moves the entries into `meta` when the router serves them. Scopes (L24 §5.6):
 * queries and the read marker `read`; creating and editing a conversation `chat`.
 */
export const conversationsMeta = {
  'conversations.list': {
    kind: 'query',
    access: 'remote-allowed',
    scope: 'read',
    since: SINCE,
    topics: defineTopics(() => ['conversations']),
  },
  'conversations.get': {
    kind: 'query',
    access: 'remote-allowed',
    scope: 'read',
    since: SINCE,
    topics: defineTopics<{ id: string }>((input) => [entityTopic('conversation', input.id)]),
  },
  'conversations.create': {
    kind: 'command',
    access: 'remote-allowed',
    scope: 'chat',
    since: SINCE,
  },
  'conversations.update': {
    kind: 'command',
    access: 'remote-allowed',
    scope: 'chat',
    since: SINCE,
    accessFor: updateAccessFor,
  },
  'conversations.markRead': {
    kind: 'command',
    access: 'remote-allowed',
    scope: 'read',
    since: SINCE,
    idempotent: true,
  },
  'conversations.markUnread': {
    kind: 'command',
    access: 'remote-allowed',
    scope: 'read',
    since: SINCE,
    idempotent: true,
  },
  'conversations.finish': {
    kind: 'command',
    access: 'remote-allowed',
    scope: 'chat',
    since: SINCE,
  },
  'conversations.archive': {
    kind: 'command',
    access: 'remote-allowed',
    scope: 'chat',
    since: SINCE,
    allowedAtCriticalDisk: true,
  },
  'conversations.reopen': {
    kind: 'command',
    access: 'remote-allowed',
    scope: 'chat',
    since: SINCE,
  },
  'conversations.delete': {
    kind: 'command',
    access: 'local-only',
    since: SINCE,
    allowedAtCriticalDisk: true,
  },
} as const satisfies Record<string, ProcedureMeta>;

export type ConversationsProcedurePath = keyof typeof conversationsMeta;
