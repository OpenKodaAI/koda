import * as z from 'zod';
import { idSchema } from '../schemas/ids';
import { AgentIdSchema } from './agent-parts';
import { HttpsUrlSchema } from './settings';
import {
  TaskPushSchema,
  TaskSourceIdSchema,
  TaskSourceSchema,
  TaskSyncStateSchema,
} from './task-sync';
import {
  LabelNameSchema,
  TaskStatusSchema,
  WorkflowStateIdSchema,
  WorkflowTriggerSchema,
} from './workflow';

/**
 * Tasks (L17 §2.1–§2.3, §3.1, §5.7, §9). `views/work.ts` stays the UI's vocabulary. Numbers that
 * come from the forge are null until it reports them: unknown is never shown as 0.
 */

/** L17 §2.1, §2.2, §3 bounds. */
export const TASK_LIMITS = {
  titleMax: 200,
  descriptionMax: 50_000,
  commentMax: 10_000,
  waitingReasonMax: 500,
  labels: 200,
  subtasks: 100,
  subtaskTitleMax: 200,
  links: 50,
  linkLabelMax: 120,
  linkHrefMax: 2_048,
  pendingSuggestions: 20,
  /** Newest history entries carried by `tasks.get`. */
  eventsInDetail: 50,
} as const;

const IsoTime = z.iso.datetime();
const Count = z.int().min(0);
const ULID = /^[0-9A-HJKMNP-TV-Z]{26}$/;

export const TaskIdSchema = idSchema('tsk');
export const TaskEventIdSchema = idSchema('tev');
export const SubtaskIdSchema = idSchema('sub');
/** Links and suggestions have no prefix of their own (L00 §4.1): a plain ULID. */
export const TaskLinkIdSchema = z.string().regex(ULID);
/** `KODA-<n>`: what people type and branches carry. */
export const TaskKeySchema = z.string().regex(/^KODA-[1-9]\d{0,8}$/);
export const TaskPrioritySchema = z.enum(['urgent', 'high', 'medium', 'low', 'none']);
export const TaskTitleSchema = z.string().trim().min(1).max(TASK_LIMITS.titleMax);
export const TaskDescriptionSchema = z.string().max(TASK_LIMITS.descriptionMax);
export const TaskLabelsSchema = z.array(LabelNameSchema).max(TASK_LIMITS.labels);

export const TaskActorSchema = z.discriminatedUnion('kind', [
  z.strictObject({ kind: z.literal('user') }),
  z.strictObject({ kind: z.literal('agent'), agentId: AgentIdSchema }),
  z.strictObject({ kind: z.literal('system') }),
  /** Someone in the other tracker, by display name. */
  z.strictObject({ kind: z.literal('external'), name: z.string().min(1).max(80) }),
]);

/** A history code of L17 §5.7 (`::status:done`). Values after the first colon are data. */
export const TaskEventCodeSchema = z
  .string()
  .max(1_024)
  .regex(/^::[a-z][a-z-]*(?::[^\r\n\0]*)?$/);

export const TaskEventSchema = z.strictObject({
  id: TaskEventIdSchema,
  at: IsoTime,
  actor: TaskActorSchema,
  /** What happened. A comment is `::comment`; its text is only ever in `text`. */
  code: TaskEventCodeSchema,
  /** Comment markdown, `''` for every other entry. Never read as a code. */
  text: z.string().max(TASK_LIMITS.commentMax),
  via: z.union([WorkflowTriggerSchema, z.literal('external')]).optional(),
  /** True while `tasks.undoTransition` would still accept it (§5.7). */
  undoable: z.boolean().optional(),
});

export const PullStageSchema = z.enum([
  'draft',
  'open',
  'review-requested',
  'changes-requested',
  'approved',
  'merged',
  'closed',
]);

const RepoName = z.string().min(1).max(513);

/** `task_development` (L17 §2.3): where the code behind the task stands. */
export const TaskDevelopmentSchema = z.strictObject({
  branch: z
    .strictObject({
      repo: RepoName,
      name: z.string().min(1).max(256),
      commits: Count.nullable(),
    })
    .optional(),
  pull: z
    .strictObject({
      repo: RepoName,
      number: z.int().positive(),
      title: z.string().max(1_024),
      stage: PullStageSchema,
      checks: z.enum(['passing', 'failing', 'running', 'none']),
      additions: Count.nullable(),
      deletions: Count.nullable(),
      /** In-app route. */
      href: z.string().max(512),
      reviewerAgentId: AgentIdSchema.optional(),
    })
    .optional(),
  run: z
    .strictObject({
      agentId: AgentIdSchema,
      state: z.enum(['working', 'waiting', 'finished', 'failed', 'stopped']),
      /** What a `waiting` run waits for: the person, or something else (L17 §4.4). */
      waiting: z.enum(['answer', 'queued', 'held', 'paused', 'interrupted']).optional(),
      /** Model text, or `''` before the run said anything. */
      summary: z.string().max(600),
      at: IsoTime,
      href: z.string().max(512).optional(),
    })
    .optional(),
});

export const TaskLinkKindSchema = z.enum(['conversation', 'pull-request', 'issue', 'url']);
/** An in-app route or a web address; the Core checks which (`tasks.bad_link`). */
export const TaskLinkHrefSchema = z.string().min(1).max(TASK_LIMITS.linkHrefMax);
export const TaskLinkSchema = z.strictObject({
  id: TaskLinkIdSchema,
  kind: TaskLinkKindSchema,
  label: z.string().max(TASK_LIMITS.linkLabelMax),
  href: TaskLinkHrefSchema,
});

/** A branch or pull request that names the task but was made by someone else (§5.5). */
export const TaskLinkSuggestionSchema = z.strictObject({
  id: TaskLinkIdSchema,
  repoId: idSchema('rep'),
  kind: z.enum(['branch', 'pull-request']),
  ref: z.string().min(1).max(256),
  foundIn: z.enum(['branch', 'title', 'body']),
  createdAt: IsoTime,
});

export const TaskExternalSchema = z.strictObject({
  /** The key people see upstream: `#412`, `ENG-123`. */
  key: z.string().min(1).max(64),
  url: HttpsUrlSchema,
  /** Absent for a one-off import. */
  linkId: TaskSourceIdSchema.optional(),
  sync: TaskSyncStateSchema,
  /** The upstream assignee nobody mapped to an agent. Display only. */
  assignee: z.string().max(300).optional(),
});

export const TaskSchema = z.strictObject({
  id: TaskIdSchema,
  key: TaskKeySchema,
  title: z.string().min(1).max(TASK_LIMITS.titleMax),
  description: TaskDescriptionSchema,
  status: TaskStatusSchema,
  stateId: WorkflowStateIdSchema,
  priority: TaskPrioritySchema,
  assigneeAgentId: AgentIdSchema.optional(),
  labels: z.array(z.string().min(1).max(40)).max(TASK_LIMITS.labels),
  waitingReason: z.string().max(TASK_LIMITS.waitingReasonMax).optional(),
  subtasks: z
    .array(
      z.strictObject({
        id: SubtaskIdSchema,
        title: z.string().min(1).max(TASK_LIMITS.subtaskTitleMax),
        done: z.boolean(),
      }),
    )
    .max(TASK_LIMITS.subtasks),
  links: z.array(TaskLinkSchema).max(TASK_LIMITS.links),
  /** Newest first. Empty in `tasks.list`; `tasks.events` pages the rest. */
  events: z.array(TaskEventSchema).max(TASK_LIMITS.eventsInDetail),
  source: TaskSourceSchema,
  repoId: idSchema('rep').optional(),
  external: TaskExternalSchema.optional(),
  development: TaskDevelopmentSchema.optional(),
  /** `tasks.get` only. */
  linkSuggestions: z.array(TaskLinkSuggestionSchema).max(TASK_LIMITS.pendingSuggestions).optional(),
  /** `tasks.get` only: values held, waiting or in conflict with the tracker. */
  pushes: z.array(TaskPushSchema).max(1_000).optional(),
  /** Pass it back as `expectedVersion`. */
  version: z.int().min(1),
  createdAt: IsoTime,
  updatedAt: IsoTime,
  /** Shown and filtered only. */
  dueAt: IsoTime.optional(),
});

/** One task by key, for chips and unfurls (`tasks.byKey`). */
export const TaskRefSchema = z.strictObject({
  id: TaskIdSchema,
  title: z.string().max(TASK_LIMITS.titleMax),
  status: TaskStatusSchema,
  stateId: WorkflowStateIdSchema,
});

/** `tasks.counts`. `needsYou` counts tasks in that state, not the needs-you list of L25. */
export const TaskCountsSchema = z.strictObject({
  byState: z.partialRecord(WorkflowStateIdSchema, Count),
  byLabel: z.record(z.string().max(40), Count),
  /** Open tasks per assigned agent. An agent without one is absent (R4511). */
  openByAgent: z.partialRecord(AgentIdSchema, Count),
  needsYou: Count,
  open: Count,
});

export type TaskPriority = z.infer<typeof TaskPrioritySchema>;
export type TaskActor = z.infer<typeof TaskActorSchema>;
export type TaskEvent = z.infer<typeof TaskEventSchema>;
export type PullStage = z.infer<typeof PullStageSchema>;
export type TaskDevelopment = z.infer<typeof TaskDevelopmentSchema>;
export type TaskLink = z.infer<typeof TaskLinkSchema>;
export type TaskLinkSuggestion = z.infer<typeof TaskLinkSuggestionSchema>;
export type TaskExternal = z.infer<typeof TaskExternalSchema>;
export type Task = z.infer<typeof TaskSchema>;
export type TaskRef = z.infer<typeof TaskRefSchema>;
export type TaskCounts = z.infer<typeof TaskCountsSchema>;
