import * as z from 'zod';
import { idSchema } from '../schemas/ids';
import { KodaErrorSchema } from '../schemas/error';
import { KeyTextSchema } from '../text';
import { EffortLevelSchema, PermissionModeSchema } from './common';

/**
 * Sessions, runs and steps (L06 §2.2–§2.3, §3.1, §4.1–§4.2; M3 freeze, m3-work-breakdown §2.1).
 * Zod-backed: Core and tests import values; the renderer imports types only.
 */

const IsoTime = z.iso.datetime();
const Count = z.number().int().min(0);

export const SessionIdSchema = idSchema('ses');
export const RunIdSchema = idSchema('run');
export const StepIdSchema = idSchema('stp');
export const MessageIdSchema = idSchema('msg');
export const CheckpointIdSchema = idSchema('chk');
export const ApprovalIdSchema = idSchema('apr');

/** L06 §2.2 `opened_reason` (`import` is written by `Conversations.importHistory`, M4). */
export const SessionReasonSchema = z.enum(['new', 'clear', 'handoff', 'rewind', 'fork', 'import']);
/** L06 §2.2 `seed` (L07 §5.13). */
export const SessionSeedSchema = z.enum(['empty', 'inherit', 'copy', 'handoff']);
/** L06 §4.5; mirror sessions only (M10), null otherwise. */
export const SyncStateSchema = z.enum(['live', 'behind', 'detached']);

/** `SessionView` (L06 §3.1 `sessions.list`, L05 §5.15 `notEnforced`; Q1). */
export const SessionViewSchema = z.object({
  id: SessionIdSchema,
  conversationId: idSchema('cnv'),
  reason: SessionReasonSchema,
  seed: SessionSeedSchema,
  parentSessionId: SessionIdSchema.optional(),
  predecessorSessionId: SessionIdSchema.optional(),
  status: z.enum(['active', 'closed']),
  createdAt: IsoTime,
  closedAt: IsoTime.nullable(),
  messageCount: Count,
  syncState: SyncStateSchema.nullable(),
  /** Enforcement rows (L05 §5.9 keys) the session's runtime does not enforce; `[]` for native. */
  notEnforced: z.array(z.string().min(1).max(32)).max(16),
});

/** L06 §4.1: 7 non-terminal states (in this order) and 3 terminal ones. */
export const RUN_NON_TERMINAL_STATES = [
  'queued',
  'running',
  'waiting_approval',
  'waiting_input',
  'paused',
  'held',
  'interrupted',
] as const;
export const RUN_TERMINAL_STATES = ['completed', 'failed', 'cancelled'] as const;
export const RunStateSchema = z.enum([...RUN_NON_TERMINAL_STATES, ...RUN_TERMINAL_STATES]);

/**
 * L00 §5.1 / L06 §4.2: the 14 hold reasons. `home` is declared for the upcaster and the M10 host
 * Core; no M3 path sets it.
 */
export const HOLD_REASONS = [
  'agent-busy',
  'task-limit',
  'channel-limit',
  'usage-limit',
  'budget',
  'offline',
  'credentials',
  'runtime-unavailable',
  'agent-paused',
  'approval-expired',
  'worktree-busy',
  'computer-busy',
  'storage',
  'home',
] as const;
export const HoldReasonSchema = z.enum(HOLD_REASONS);

/** L06 §2.3 `trigger`. */
export const RunTriggerSchema = z.enum([
  'user',
  'retry',
  'task',
  'automation',
  'routine',
  'channel',
  'delegate',
  'recovery',
]);
/** L06 §2.3 `instruction_source` (L09 §5.6). */
export const InstructionSourceSchema = z.enum(['owner', 'agent', 'external']);

/** L06 §2.3 `steps.kind`. `steps.origin` is not created (L06 §11, core3#15). */
export const StepKindSchema = z.enum(['model', 'tool']);
/** L06 §2.3 / L08 §4.1: the one status enum of `steps` and `tool_calls`. */
export const STEP_STATUSES = [
  'pending',
  'awaiting_approval',
  'running',
  'done',
  'failed',
  'denied',
  'cancelled',
  'unknown',
  'skipped',
] as const;
export const StepStatusSchema = z.enum(STEP_STATUSES);

/** One step of `RunView` (L06 §3.1 "steps summary, unknown steps"). */
export const StepViewSchema = z.object({
  id: StepIdSchema,
  ord: Count,
  kind: StepKindSchema,
  status: StepStatusSchema,
  /** Tool steps: the tool name; model steps: null. */
  toolName: z.string().max(64).nullable(),
  messageId: MessageIdSchema.nullable(),
  errorCode: z.string().max(128).nullable(),
  createdAt: IsoTime,
  endedAt: IsoTime.nullable(),
});

/** L06 §3.1 `RunView`: state, hold, steps summary and the steps whose outcome is unknown. */
export const RunViewSchema = z.object({
  id: RunIdSchema,
  sessionId: SessionIdSchema,
  conversationId: idSchema('cnv'),
  agentId: idSchema('agt'),
  state: RunStateSchema,
  holdReason: HoldReasonSchema.nullable(),
  holdUntil: IsoTime.nullable(),
  /** The state a `paused` run returns to (`held(approval-expired)` is `held`). */
  resumeTo: RunStateSchema.nullable(),
  pauseRequested: z.boolean(),
  trigger: RunTriggerSchema,
  instructionSource: InstructionSourceSchema,
  unattended: z.boolean(),
  inputMessageId: MessageIdSchema.nullable(),
  queueOrd: Count,
  runtime: z.string().min(1).max(32),
  modelId: z.string().min(1).max(256),
  effort: EffortLevelSchema.nullable(),
  permissionMode: PermissionModeSchema,
  retryOfRunId: RunIdSchema.nullable(),
  parentRunId: RunIdSchema.nullable(),
  rootRunId: RunIdSchema,
  stepsCount: Count,
  /** The last steps (at most 20, newest last). */
  steps: z.array(StepViewSchema).max(20),
  unknownStepIds: z.array(StepIdSchema).max(16),
  error: KodaErrorSchema.nullable(),
  queuedAt: IsoTime,
  startedAt: IsoTime.nullable(),
  endedAt: IsoTime.nullable(),
  updatedAt: IsoTime,
  /**
   * The taint of the run's session (L09 §5.15), for what the renderer may do without a click
   * (L03 §5.10: an allow-listed image host loads directly only in a `clean` run). Absent: not
   * reported (an older Core, the mock); treat as not clean. Additive at 0.4.0.
   */
  sessionTaint: z.enum(['clean', 'exposed', 'tainted']).optional(),
  /** The host still has to hear of the stop (L24b §5.24). Additive at 0.11.0. */
  stopping: z.literal(true).optional(),
  /** In the open runs of a conversation: its members read the message first (L19 §5.1.1). */
  listening: z.literal(true).optional(),
});

/**
 * L06 §5.14 run facts, the input of L10's mood (`runs.liveFacts`). `openStep` is the kind of the
 * open step, `streamingText` whether visible text is streaming, `request` the title of the open
 * approval or input request as a message key.
 */
export const RunLiveFactsSchema = z.object({
  runId: RunIdSchema,
  conversationId: idSchema('cnv'),
  state: RunStateSchema,
  openStep: StepKindSchema.nullable(),
  streamingText: z.boolean(),
  hasUnknownStep: z.boolean(),
  request: KeyTextSchema.nullable(),
  /** The newest running call's activity (`tool.activity.*` key with its target, L08 §9.2). */
  activity: KeyTextSchema.nullable(),
  endedAt: IsoTime.nullable(),
});

/** L06 §2.6 `checkpoints.kind`; only `preimage` is written at M3 (Q10). */
export const CheckpointKindSchema = z.enum(['git', 'preimage']);
export const CheckpointStatusSchema = z.enum(['ok', 'skipped']);

/** L06 §2.6 `processes.owner`. */
export const ProcessOwnerSchema = z.enum([
  'tool',
  'runtime',
  'mcp',
  'terminal',
  'browser',
  'git',
  'embedder',
  'lsp',
]);

export type SessionReason = z.infer<typeof SessionReasonSchema>;
export type SessionSeed = z.infer<typeof SessionSeedSchema>;
export type SyncState = z.infer<typeof SyncStateSchema>;
export type SessionView = z.infer<typeof SessionViewSchema>;
export type RunState = z.infer<typeof RunStateSchema>;
export type HoldReason = z.infer<typeof HoldReasonSchema>;
export type RunTrigger = z.infer<typeof RunTriggerSchema>;
export type InstructionSource = z.infer<typeof InstructionSourceSchema>;
export type StepKind = z.infer<typeof StepKindSchema>;
export type StepStatus = z.infer<typeof StepStatusSchema>;
export type StepView = z.infer<typeof StepViewSchema>;
export type RunView = z.infer<typeof RunViewSchema>;
export type RunLiveFacts = z.infer<typeof RunLiveFactsSchema>;
export type CheckpointKind = z.infer<typeof CheckpointKindSchema>;
export type ProcessOwner = z.infer<typeof ProcessOwnerSchema>;
