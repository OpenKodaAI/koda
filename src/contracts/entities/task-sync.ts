import * as z from 'zod';
import { ErrorCodeSchema } from '../schemas/error';
import { idSchema } from '../schemas/ids';
import { AgentIdSchema } from './agent-parts';
import { AccountIdSchema } from './integrations';
import { HttpsUrlSchema } from './settings';
import { WorkflowStateIdSchema } from './workflow';

/**
 * Tasks shared with another tracker (L17 §2.2, §2.2.1, §4.5, §4.6, §5.10): the link to a Linear
 * team or Jira project, and the values that wait to be sent there.
 */

export const TASK_SOURCES = ['koda', 'github', 'gitlab', 'linear', 'jira'] as const;
export const TaskSourceSchema = z.enum(TASK_SOURCES);
/** Trackers with a source link. GitHub and GitLab issues go through the forge connector (L20). */
export const LinkedSourceSchema = z.enum(['linear', 'jira']);

export const TASK_SOURCE_LIMITS = {
  links: 50,
  filterMax: 500,
  upstreamStates: 500,
  upstreamUsers: 1_000,
  scopeNameMax: 300,
  scopes: 500,
} as const;

export const TaskSourceIdSchema = idSchema('tsl');
export const OutboxIdSchema = idSchema('tso');
/** An id or key the vendor chose. */
export const UpstreamIdSchema = z.string().min(1).max(256);
const UpstreamName = z.string().max(300);
const IsoTime = z.iso.datetime();
const Count = z.int().min(0);

/** `in`: upstream state → Koda state. `out`: Koda state → upstream state, `null` = never sent. */
export const TaskStateMapSchema = z.strictObject({
  in: z
    .record(UpstreamIdSchema, WorkflowStateIdSchema)
    .refine((map) => Object.keys(map).length <= TASK_SOURCE_LIMITS.upstreamStates),
  out: z.partialRecord(WorkflowStateIdSchema, UpstreamIdSchema.nullable()),
});
/** Upstream user → the agent that takes their issues. */
export const TaskAssigneeMapSchema = z
  .record(UpstreamIdSchema, AgentIdSchema)
  .refine((map) => Object.keys(map).length <= TASK_SOURCE_LIMITS.upstreamUsers);

export const TaskSourceStateSchema = z.enum(['active', 'paused', 'disconnected']);
export const TaskSourceReasonSchema = z.enum([
  'user',
  'account',
  'scope_missing',
  'schema',
  /** A workspace import paused it (R4130). */
  'import',
]);
export const TaskImportModeSchema = z.enum(['manual', 'auto']);
export const TaskTransportSchema = z.enum(['api', 'mcp']);

/** `taskSources.*`: one linked Linear team or Jira project. */
export const TaskSourceLinkSchema = z.strictObject({
  id: TaskSourceIdSchema,
  source: LinkedSourceSchema,
  accountId: AccountIdSchema,
  scopeKind: z.enum(['linear-team', 'jira-project']),
  scopeId: UpstreamIdSchema,
  scopeName: z.string().max(TASK_SOURCE_LIMITS.scopeNameMax),
  /** `mcp` can import and refresh, never write back (§5.10.1). */
  transport: TaskTransportSchema,
  importMode: TaskImportModeSchema,
  filter: z.string().max(TASK_SOURCE_LIMITS.filterMax),
  twoWay: z.boolean(),
  pushAgentComments: z.boolean(),
  pushAgentText: z.boolean(),
  assignUpstream: z.boolean(),
  stateMap: TaskStateMapSchema,
  assigneeMap: TaskAssigneeMapSchema,
  defaultAssigneeAgentId: AgentIdSchema.nullable(),
  state: TaskSourceStateSchema,
  pausedReason: TaskSourceReasonSchema.optional(),
  /** Outbox rows not sent yet, those held for the user included. */
  pendingPushes: Count,
  conflicts: Count,
  lastSyncedAt: IsoTime.nullable(),
  createdAt: IsoTime,
  updatedAt: IsoTime,
});

/** `taskSources.preview`: what the link editor needs before the link exists. */
export const TaskSourcePreviewSchema = z.strictObject({
  scopeName: z.string().max(TASK_SOURCE_LIMITS.scopeNameMax),
  upstreamStates: z
    .array(z.strictObject({ id: UpstreamIdSchema, name: UpstreamName, type: UpstreamName }))
    .max(TASK_SOURCE_LIMITS.upstreamStates),
  users: z
    .array(z.strictObject({ id: UpstreamIdSchema, name: UpstreamName }))
    .max(TASK_SOURCE_LIMITS.upstreamUsers),
  defaultStateMap: TaskStateMapSchema,
  transport: TaskTransportSchema,
  needs: z.literal('api-credential').optional(),
});

/** `taskSources.scopes`: a team or project that can be linked. The key is the prefix of its issues. */
export const TaskScopeSchema = z.strictObject({
  id: UpstreamIdSchema,
  key: z.string().min(1).max(64).nullable(),
  name: z.string().max(TASK_SOURCE_LIMITS.scopeNameMax),
});

/** One result of `tasks.searchExternal`. `imported` names the task that already holds the issue. */
export const ExternalTaskSchema = z.strictObject({
  ref: UpstreamIdSchema,
  key: z.string().min(1).max(64),
  title: z.string().max(1_000),
  url: HttpsUrlSchema,
  state: UpstreamName,
  imported: idSchema('tsk').nullable(),
});

/** `task_sync_outbox.field`: what a two-way link keeps in step. */
export const TaskSyncFieldSchema = z.enum([
  'state',
  'title',
  'description',
  'priority',
  'due',
  'labels',
  'assignee',
  'comment',
]);
/** Fields that can end in a conflict. Comments never do (§4.6). */
export const TaskConflictFieldSchema = TaskSyncFieldSchema.exclude(['comment']);
export const TaskHoldReasonSchema = z.enum(['held_text', 'other_issue', 'agent_comment']);

/**
 * A value that has not reached the tracker, as the drawer shows it (L17 §4.6, §9): held for the
 * user, waiting its turn, or in conflict. Final rows are never listed.
 */
export const TaskPushSchema = z.strictObject({
  id: OutboxIdSchema,
  field: TaskSyncFieldSchema,
  /** The value in Koda: the text, a state id, a date, or labels joined by commas. */
  value: z.string().max(50_000),
  /** `comment` only: the history entry it stands for. */
  eventId: idSchema('tev').optional(),
  state: z.enum(['awaiting-user', 'pending', 'sending', 'conflict']),
  /** Set while a hold exists. A refused comment waits without one and carries `errorCode`. */
  reason: TaskHoldReasonSchema.optional(),
  /** What the run that wrote it had read (L09 §4.3). */
  sources: z.array(z.string().max(512)).max(20).optional(),
  errorCode: ErrorCodeSchema.optional(),
  since: IsoTime,
});

/** The sync chip of a task (L17 §9). */
export const TaskSyncStateSchema = z.enum([
  'synced',
  'pending',
  'held',
  'conflict',
  'disconnected',
]);

export type TaskSource = z.infer<typeof TaskSourceSchema>;
export type TaskStateMap = z.infer<typeof TaskStateMapSchema>;
export type TaskSourceLink = z.infer<typeof TaskSourceLinkSchema>;
export type TaskSourcePreview = z.infer<typeof TaskSourcePreviewSchema>;
export type TaskScope = z.infer<typeof TaskScopeSchema>;
export type ExternalTask = z.infer<typeof ExternalTaskSchema>;
export type TaskSyncField = z.infer<typeof TaskSyncFieldSchema>;
export type TaskHoldReason = z.infer<typeof TaskHoldReasonSchema>;
export type TaskPush = z.infer<typeof TaskPushSchema>;
export type TaskSyncState = z.infer<typeof TaskSyncStateSchema>;
