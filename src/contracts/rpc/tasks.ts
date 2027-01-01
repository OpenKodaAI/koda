import { oc } from '@orpc/contract';
import * as z from 'zod';
import { AgentIdSchema } from '../entities/agent-parts';
import { AccountIdSchema } from '../entities/integrations';
import { RunIdSchema } from '../entities/session';
import {
  ExternalTaskSchema,
  LinkedSourceSchema,
  TaskSourceSchema,
  UpstreamIdSchema,
} from '../entities/task-sync';
import {
  SubtaskIdSchema,
  TASK_LIMITS,
  TaskCountsSchema,
  TaskDescriptionSchema,
  TaskEventIdSchema,
  TaskEventSchema,
  TaskIdSchema,
  TaskKeySchema,
  TaskLabelsSchema,
  TaskLinkHrefSchema,
  TaskLinkIdSchema,
  TaskLinkKindSchema,
  TaskPrioritySchema,
  TaskRefSchema,
  TaskSchema,
  TaskTitleSchema,
} from '../entities/tasks';
import {
  LabelNameSchema,
  TaskStatusSchema,
  WORKFLOW_LIMITS,
  WorkflowStateIdSchema,
} from '../entities/workflow';
import { idSchema } from '../schemas/ids';
import { CursorSchema, OkResultSchema, commandInput, commandResult, page } from './common';
import { externalTasks } from './task-external';

/**
 * `tasks.*` (L17 §3.1, §3.2). Every command answers with the updated `Task` unless its comment says
 * otherwise. Metadata: `work-meta.ts`. Every procedure may also answer the generic `rpc.*` errors.
 */

export const TASK_RPC_LIMITS = {
  listMax: 500,
  eventsMax: 200,
  keysMax: 50,
  queryMax: 200,
  externalMax: 25,
} as const;

const IsoTime = z.iso.datetime();
const RepoId = idSchema('rep');
const Search = z.string().max(TASK_RPC_LIMITS.queryMax);
const task = commandResult(TaskSchema);
const byTask = { id: TaskIdSchema };
/** An agent, or `lead` for the team's lead. */
const Assignee = z.union([AgentIdSchema, z.literal('lead')]);
const oneState = (value: { stateId?: unknown; status?: unknown }) =>
  value.stateId === undefined || value.status === undefined;
const ONE_STATE = { path: ['status'], message: 'name a state or a status, not both' };

/** The UI's `TaskFilters`. A field left out matches everything (§5.8). */
export const TaskFiltersSchema = z.strictObject({
  states: z.array(WorkflowStateIdSchema).max(WORKFLOW_LIMITS.states).optional(),
  assignees: z
    .array(z.union([AgentIdSchema, z.literal('unassigned')]))
    .max(200)
    .optional(),
  priorities: z.array(TaskPrioritySchema).max(5).optional(),
  labels: z.array(LabelNameSchema).max(WORKFLOW_LIMITS.labels).optional(),
  sources: z.array(TaskSourceSchema).max(5).optional(),
});

const patch = {
  title: TaskTitleSchema.optional(),
  description: TaskDescriptionSchema.optional(),
  stateId: WorkflowStateIdSchema.optional(),
  /** Stands for the first state of its kind. */
  status: TaskStatusSchema.optional(),
  priority: TaskPrioritySchema.optional(),
  labels: TaskLabelsSchema.optional(),
};

export const tasksContract = {
  /** `rank` is the board order, `updated` the newest first. `events` is empty in each task. */
  list: oc
    .input(
      z.strictObject({
        filters: TaskFiltersSchema.optional(),
        query: Search.optional(),
        showClosed: z.boolean().optional(),
        sort: z.enum(['rank', 'updated']).optional(),
        cursor: CursorSchema.optional(),
        /** Default 200. */
        limit: z.int().min(1).max(TASK_RPC_LIMITS.listMax).optional(),
      }),
    )
    .output(page(TaskSchema, TASK_RPC_LIMITS.listMax)),
  /** Errors: `tasks.not_found`. */
  get: oc.input(z.strictObject(byTask)).output(TaskSchema),
  /** Newest first. Errors: `tasks.not_found`. */
  events: oc
    .input(
      z.strictObject({
        taskId: TaskIdSchema,
        cursor: CursorSchema.optional(),
        /** Default 50. */
        limit: z.int().min(1).max(TASK_RPC_LIMITS.eventsMax).optional(),
      }),
    )
    .output(page(TaskEventSchema, TASK_RPC_LIMITS.eventsMax)),
  /** Errors: none. */
  counts: oc.input(z.strictObject({})).output(TaskCountsSchema),
  /** A key without a task is left out. Errors: none. */
  byKey: oc
    .input(z.strictObject({ keys: z.array(TaskKeySchema).max(TASK_RPC_LIMITS.keysMax) }))
    .output(z.record(TaskKeySchema, TaskRefSchema)),
  /** By key, URL or words. Errors: `integrations.not_connected`. */
  searchExternal: oc
    .input(
      z.strictObject({
        source: LinkedSourceSchema,
        accountId: AccountIdSchema,
        query: Search,
        scopeId: UpstreamIdSchema.optional(),
      }),
    )
    .output(z.array(ExternalTaskSchema).max(TASK_RPC_LIMITS.externalMax)),
  /** Errors: `tasks.invalid_state`, `tasks.agent_not_found`, `tasks.limit_reached`, `agent.no_lead`. */
  create: oc
    .input(
      commandInput({
        ...patch,
        title: TaskTitleSchema,
        assigneeAgentId: Assignee.optional(),
        dueAt: IsoTime.optional(),
        repoId: RepoId.optional(),
        /** Starts the assigned agent at once. */
        start: z.boolean().optional(),
      }).refine(oneState, ONE_STATE),
    )
    .output(task),
  /** Errors: `tasks.not_found`, `db.conflict`, `tasks.invalid_state`, `tasks.agent_not_found`, `agent.no_lead`. */
  update: oc
    .input(
      commandInput({
        ...byTask,
        /** `version` of the task that was edited. */
        expectedVersion: z.int().min(1).optional(),
        patch: z
          .strictObject({
            ...patch,
            assigneeAgentId: Assignee.nullable().optional(),
            dueAt: IsoTime.nullable().optional(),
            /** The text is an agent's: the user can only clear it. */
            waitingReason: z.null().optional(),
            repoId: RepoId.optional(),
          })
          .refine(oneState, ONE_STATE),
      }),
    )
    .output(task),
  /** `beforeId` null puts it last. Errors: `tasks.not_found`, `tasks.invalid_state`. */
  move: oc
    .input(
      commandInput({
        ...byTask,
        stateId: WorkflowStateIdSchema,
        beforeId: TaskIdSchema.nullable(),
      }),
    )
    .output(task),
  /**
   * Answers with the new `TaskEvent`. The Core checks the length so the answer has its own code.
   * Errors: `tasks.not_found`, `tasks.comment_too_long`, `tasks.no_assignee` (`reopenAndStart`).
   */
  comment: oc
    .input(
      commandInput({
        ...byTask,
        text: z.string().min(1).max(TASK_LIMITS.descriptionMax),
        reopenAndStart: z.boolean().optional(),
      }),
    )
    .output(commandResult(TaskEventSchema)),
  /** Errors: `tasks.not_found`, `tasks.subtask_limit`. */
  addSubtask: oc.input(commandInput({ ...byTask, title: TaskTitleSchema })).output(task),
  /** This one and the three below: `tasks.not_found`, `rpc.not_found` (unknown subtask). */
  renameSubtask: oc
    .input(commandInput({ ...byTask, subtaskId: SubtaskIdSchema, title: TaskTitleSchema }))
    .output(task),
  toggleSubtask: oc.input(commandInput({ ...byTask, subtaskId: SubtaskIdSchema })).output(task),
  removeSubtask: oc.input(commandInput({ ...byTask, subtaskId: SubtaskIdSchema })).output(task),
  reorderSubtask: oc
    .input(
      commandInput({
        ...byTask,
        subtaskId: SubtaskIdSchema,
        beforeId: SubtaskIdSchema.nullable(),
      }),
    )
    .output(task),
  /** Errors: `tasks.not_found`, `tasks.link_limit`, `tasks.bad_link`. */
  addLink: oc
    .input(
      commandInput({
        ...byTask,
        kind: TaskLinkKindSchema,
        label: z.string().trim().min(1).max(TASK_LIMITS.linkLabelMax),
        href: TaskLinkHrefSchema,
      }),
    )
    .output(task),
  /** Errors: `tasks.not_found`, `rpc.not_found` (unknown link). */
  removeLink: oc.input(commandInput({ ...byTask, linkId: TaskLinkIdSchema })).output(task),
  /** Both: `tasks.not_found`, `tasks.suggestion_not_found`. */
  acceptLinkSuggestion: oc
    .input(commandInput({ ...byTask, suggestionId: TaskLinkIdSchema }))
    .output(task),
  dismissLinkSuggestion: oc
    .input(commandInput({ ...byTask, suggestionId: TaskLinkIdSchema }))
    .output(task),
  /**
   * Errors: `tasks.not_found`, `tasks.no_assignee`, `tasks.already_running`, `agent.archived`,
   * `tasks.chain_limit`.
   */
  start: oc
    .input(commandInput(byTask))
    .output(commandResult(z.strictObject({ runId: RunIdSchema }))),
  /** Errors: `tasks.not_found`, `tasks.not_running`. */
  stop: oc.input(commandInput(byTask)).output(OkResultSchema),
  /** Errors: `tasks.undo_expired`, `tasks.undo_stale`. */
  undoTransition: oc.input(commandInput({ eventId: TaskEventIdSchema })).output(task),
  /** Errors: `tasks.not_found`, `tasks.repo_required`, the Git errors of L20 (`code.*`). */
  createBranch: oc
    .input(
      commandInput({
        ...byTask,
        repoId: RepoId.optional(),
        base: z.string().min(1).max(256).optional(),
      }),
    )
    .output(commandResult(z.strictObject({ branch: z.string().min(1).max(256) }))),
  ...externalTasks,
};
