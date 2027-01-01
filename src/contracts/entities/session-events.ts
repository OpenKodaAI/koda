import * as z from 'zod';
import { PermissionModeSchema } from './common';
import { idSchema } from '../schemas/ids';
import { SkillIdSchema } from './skills';
import { BlobIdSchema } from './storage';
import { MessageBlockSchema, WorkChangeSchema } from './message-blocks';
import {
  ConversationNoticeSchema,
  MessageAuthorSchema,
  MessageSchema,
  SessionCursorSchema,
} from './message';
import { COMPUTER_EVENT_PAYLOADS } from './computer-events';
import {
  ApprovalIdSchema,
  CheckpointIdSchema,
  CheckpointKindSchema,
  CheckpointStatusSchema,
  HoldReasonSchema,
  MessageIdSchema,
  RunIdSchema,
  RunLiveFactsSchema,
  RunStateSchema,
  RunTriggerSchema,
  SessionIdSchema,
  SessionReasonSchema,
  SessionSeedSchema,
  StepIdSchema,
  StepStatusSchema,
} from './session';

/**
 * `session_events` (L06 §3.4) and the `sessions.events` stream items (L06 §3.3, §5.2). Every
 * persisted type is at `v = 1`. Payloads owned by L08 (`tool.*`, `input.*`) and L07 (`context.*`,
 * `turn.context`) carry ids and enums; the full rows are read through their queries.
 */

export const SESSION_EVENT_VERSION = 1;

const Count = z.number().int().min(0);
const IsoTime = z.iso.datetime();
const AgentId = idSchema('agt');
const ToolName = z.string().min(1).max(128);
const ActivityKey = z.string().min(1).max(200);
const ModelRef = z.object({ modelId: z.string().min(1).max(256), runtime: z.string().max(32) });
const ErrorParams = z.record(z.string().max(64), z.union([z.string().max(512), z.number()]));
const InputKind = z.enum(['ask_user', 'request_decision', 'elicitation', 'sign_in', 'secure_form']);
const RequestId = z.string().min(1).max(64);

const ToolStep = { stepId: StepIdSchema, runId: RunIdSchema };

/** Payload schema of every persisted type, by `type` (L06 §3.4). */
export const SESSION_EVENT_PAYLOADS = {
  'session.opened': z.object({
    reason: SessionReasonSchema,
    seed: SessionSeedSchema,
    parentSessionId: SessionIdSchema.optional(),
    parentSeq: Count.optional(),
    predecessorSessionId: SessionIdSchema.optional(),
    copiedFrom: z
      .object({ conversationId: idSchema('cnv'), sessionId: SessionIdSchema, upToSeq: Count })
      .optional(),
  }),
  'session.closed': z.object({ reason: SessionReasonSchema }),
  'message.created': z.object({
    messageId: MessageIdSchema,
    ord: Count,
    author: MessageAuthorSchema,
    blocks: z.array(MessageBlockSchema).max(200),
    replyToId: MessageIdSchema.optional(),
    notice: ConversationNoticeSchema.optional(),
    runId: RunIdSchema.optional(),
    copiedFromId: MessageIdSchema.optional(),
    imported: z.literal(true).optional(),
    deliveredBy: z
      .object({ runId: RunIdSchema, taint: z.enum(['clean', 'exposed', 'tainted']) })
      .optional(),
  }),
  'message.block_snapshot': z.object({
    messageId: MessageIdSchema,
    index: Count,
    block: MessageBlockSchema,
  }),
  'message.block_closed': z.object({
    messageId: MessageIdSchema,
    index: Count,
    block: MessageBlockSchema,
  }),
  'message.block_updated': z.object({
    messageId: MessageIdSchema,
    index: Count,
    block: MessageBlockSchema,
    by: z.string().min(1).max(128),
  }),
  /** One row of a `work` block. The whole block would be stored again for each call of the group. */
  'message.work_updated': WorkChangeSchema.extend({ messageId: MessageIdSchema, index: Count }),
  'message.blocks_discarded': z.object({
    messageId: MessageIdSchema,
    fromIndex: Count,
    reason: z.literal('retry'),
  }),
  'message.completed': z.object({
    messageId: MessageIdSchema,
    status: z.enum(['complete', 'stopped', 'failed', 'steered']),
  }),
  'message.superseded': z.object({ messageId: MessageIdSchema, byMessageId: MessageIdSchema }),
  'message.deleted': z.object({ messageId: MessageIdSchema }),
  'messages.rewound': z.object({ fromOrd: Count }),
  'reaction.set': z.object({
    messageId: MessageIdSchema,
    emoji: z.string().min(1).max(32),
    actor: z.string().min(1).max(64),
    on: z.boolean(),
  }),
  'member.joined': z.object({ agentId: AgentId, via: z.string().min(1).max(32) }),
  'member.left': z.object({ agentId: AgentId, via: z.string().min(1).max(32) }),
  'run.queued': z.object({
    runId: RunIdSchema,
    trigger: RunTriggerSchema,
    inputMessageId: MessageIdSchema.optional(),
    directive: z
      .discriminatedUnion('kind', [
        z.object({ kind: z.literal('remember') }),
        z.object({ kind: z.literal('skill'), id: SkillIdSchema, version: z.int().positive() }),
      ])
      .optional(),
    queueOrd: Count,
    /** The members of a channel read the message first, and the ones it concerns answer (L19 §5.1.1). */
    listening: z.literal(true).optional(),
  }),
  'run.state_changed': z.object({
    runId: RunIdSchema,
    from: RunStateSchema,
    to: RunStateSchema,
    holdReason: HoldReasonSchema.optional(),
    holdUntil: IsoTime.optional(),
    errorCode: z.string().max(128).optional(),
    errorParams: ErrorParams.optional(),
  }),
  'run.steered': z.object({ runId: RunIdSchema, messageId: MessageIdSchema }),
  'step.started': z.object({
    stepId: StepIdSchema,
    kind: z.literal('model'),
    activityKey: ActivityKey.optional(),
    effectiveEffort: z.string().max(16).optional(),
  }),
  'step.finished': z.object({
    stepId: StepIdSchema,
    status: StepStatusSchema,
    usageEventId: idSchema('use').optional(),
  }),
  'turn.context': z.object({
    runId: RunIdSchema,
    blobId: BlobIdSchema,
    sha256: z.string().regex(/^[0-9a-f]{64}$/),
    tokens: Count,
    categories: z.record(z.string().max(32), Count),
  }),
  'tool.requested': z.object({
    ...ToolStep,
    toolName: ToolName,
    classes: z.array(z.string().max(16)).max(9),
  }),
  'tool.decided': z.object({
    ...ToolStep,
    decision: z.enum(['allow', 'ask', 'deny']),
    reasonCodes: z.array(z.string().max(64)).max(16),
    approvalId: ApprovalIdSchema.optional(),
  }),
  'tool.started': z.object({ ...ToolStep, idempotencyKey: StepIdSchema, activityKey: ActivityKey }),
  'tool.finished': z.object({
    ...ToolStep,
    resultBytes: Count,
    truncated: z.boolean(),
    integrationAccountId: z.string().max(64).optional(),
  }),
  'tool.failed': z.object({ ...ToolStep, errorCode: z.string().max(128) }),
  'tool.denied': z.object({ ...ToolStep, reasonCodes: z.array(z.string().max(64)).max(16) }),
  'tool.cancelled': z.object({ ...ToolStep, reason: z.string().max(64) }),
  'tool.unknown': z.object(ToolStep),
  'tool.resolved': z.object({
    stepId: StepIdSchema,
    resolution: z.enum(['happened', 'run_again', 'skip']),
  }),
  'tools.loaded': z.object({ runId: RunIdSchema, names: z.array(ToolName).max(64) }),
  'approval.requested': z.object({ approvalId: ApprovalIdSchema, runId: RunIdSchema.optional() }),
  'approval.resolved': z.object({ approvalId: ApprovalIdSchema }),
  'input.requested': z.object({ requestId: RequestId, kind: InputKind }),
  'input.answered': z.object({ requestId: RequestId, kind: InputKind }),
  'input.expired': z.object({ requestId: RequestId, kind: InputKind }),
  ...COMPUTER_EVENT_PAYLOADS,
  'context.compacted': z.object({
    compactionId: z.string().min(1).max(64),
    trigger: z.string().max(32),
    strategy: z.string().max(32),
    boundarySeq: Count,
    tokensBefore: Count,
    tokensAfter: Count,
  }),
  'context.compaction_failed': z.object({
    compactionId: z.string().min(1).max(64),
    errorCode: z.string().max(128),
    fellBackTo: z.string().max(32),
  }),
  'context.cleared': z.object({ newSessionId: SessionIdSchema }),
  'model.switched': z.object({ from: ModelRef, to: ModelRef, handoff: z.boolean() }),
  'model.fallback': z.object({
    from: z.string().max(256),
    to: z.string().max(256),
    reason: z.string().max(64),
    /** Until when the model that was left has nothing to give, when the provider said it. */
    resetsAt: IsoTime.optional(),
  }),
  'model.effort_adjusted': z.object({
    from: z.string().max(16),
    to: z.string().max(16),
    modelId: z.string().max(256),
  }),
  'model.fallback_blocked': z.object({
    to: z.string().max(256),
    /** `unreachable`: the host of the run cannot get to that provider (L24b §5.15). */
    reason: z.enum(['crossing', 'unreachable']),
  }),
  'queue.paused': z.object({ afterRunId: RunIdSchema.optional() }),
  'queue.continued': z.object({ afterRunId: RunIdSchema.optional() }),
  'runtime.full_access_capped': z.object({
    runId: RunIdSchema,
    runtime: z.string().max(32),
    targetKey: z.string().max(64),
    unenforced: z.array(z.string().max(32)).max(16),
    /** The mode of the run instead. */
    mode: PermissionModeSchema,
  }),
  'checkpoint.created': z.object({
    checkpointId: CheckpointIdSchema,
    kind: CheckpointKindSchema,
    status: CheckpointStatusSchema,
  }),
  'home.deferred_result': z.object({
    callId: z.string().min(1).max(64),
    service: z.string().max(64),
    runId: RunIdSchema,
    result: z.unknown(),
  }),
  'usage.recorded': z.object({ usageEventId: idSchema('use') }),
} as const;

export type SessionEventType = keyof typeof SESSION_EVENT_PAYLOADS;
export const SESSION_EVENT_TYPES = Object.keys(SESSION_EVENT_PAYLOADS) as SessionEventType[];

/** A persisted event as `sessions.events` delivers it (`kind: 'event'`). */
export const SessionEventItemSchema = z.object({
  kind: z.literal('event'),
  sessionId: SessionIdSchema,
  seq: z.number().int().min(1),
  type: z.enum(SESSION_EVENT_TYPES as [SessionEventType, ...SessionEventType[]]),
  v: z.number().int().min(1),
  at: IsoTime,
  runId: RunIdSchema.nullable(),
  /** Validated against `SESSION_EVENT_PAYLOADS[type]` by the producer and by the upcaster. */
  payload: z.record(z.string(), z.unknown()),
});

/** L06 §3.3 delta item: ephemeral, never persisted. */
export const SessionDeltaItemSchema = z.object({
  kind: z.literal('delta'),
  messageId: MessageIdSchema,
  blockIndex: Count,
  channel: z.enum(['text', 'reasoning', 'tool_args']),
  offset: Count,
  text: z.string().max(65_536),
  afterSeq: Count,
});

/**
 * L08 §3.4 `tool.output`: live output of a running tool call (a shell's merged output), already
 * passed through the streaming redactor and coalesced (50 ms). Ephemeral, never persisted (L06
 * §3.4); `offset` counts the characters of the call's output sent before this item, so a client
 * appends in order and drops what it already has. The final result comes with `tool.finished`.
 * Added in 0.4.0 (additive; M3 N2).
 */
export const SessionToolOutputItemSchema = z.object({
  kind: z.literal('tool.output'),
  sessionId: SessionIdSchema,
  runId: RunIdSchema,
  stepId: StepIdSchema,
  offset: Count,
  text: z.string().max(65_536),
});

/** The live state a (re)subscriber starts from (L06 §5.2): open runs and streaming text. */
export const LiveSnapshotItemSchema = z.object({
  kind: z.literal('live.snapshot'),
  asOf: SessionCursorSchema,
  runs: z.array(RunLiveFactsSchema).max(32),
  streaming: z
    .array(
      z.object({ messageId: MessageIdSchema, blockIndex: Count, text: z.string().max(1_048_576) }),
    )
    .max(32),
});

/** The conversation's active session changed (clear, handoff, rewind; L06 §5.2). */
export const SessionSwitchedItemSchema = z.object({
  kind: z.literal('session.switched'),
  fromSessionId: SessionIdSchema,
  toSessionId: SessionIdSchema,
  reason: SessionReasonSchema,
});

/**
 * What waits for the host of the conversation (L24b §5.24, §5.25): every message it has not shown
 * so far, and the messages that are gone here and still to be deleted there. The whole of both, so
 * a client replaces what it had. Ephemeral: the log of such a session is the host's.
 */
export const SessionPendingItemSchema = z.object({
  kind: z.literal('session.pending'),
  sessionId: SessionIdSchema,
  messages: z.array(MessageSchema).max(100),
  hidden: z.array(MessageIdSchema).max(1_000),
});

export const SessionStreamItemSchema = z.discriminatedUnion('kind', [
  SessionEventItemSchema,
  SessionDeltaItemSchema,
  SessionToolOutputItemSchema,
  LiveSnapshotItemSchema,
  SessionSwitchedItemSchema,
  SessionPendingItemSchema,
  z.object({ kind: z.literal('lagged'), resumeAfter: SessionCursorSchema }),
  z.object({ kind: z.literal('heartbeat'), at: IsoTime }),
  z.object({ kind: z.literal('resync'), head: SessionCursorSchema }),
]);

/**
 * One upcaster (L06 §5.2): turns a stored payload of version `from` into version `from + 1`. The
 * table is keyed by type; a type without entries is at v1. Pure, never throws on a valid row.
 */
export type SessionEventUpcaster = (payload: Record<string, unknown>) => Record<string, unknown>;
export type SessionEventUpcasterTable = Partial<
  Record<SessionEventType, Readonly<Record<number, SessionEventUpcaster>>>
>;

export type SessionEventItem = z.infer<typeof SessionEventItemSchema>;
export type SessionDeltaItem = z.infer<typeof SessionDeltaItemSchema>;
export type SessionToolOutputItem = z.infer<typeof SessionToolOutputItemSchema>;
export type SessionStreamItem = z.infer<typeof SessionStreamItemSchema>;
