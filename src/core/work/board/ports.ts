import type { EffectiveMode } from '@koda/contracts/entities/guardrails';
import type { TaskSyncField } from '@koda/contracts/entities/task-sync';
import type { Task, TaskActor, TaskEvent } from '@koda/contracts/entities/tasks';
import type { TaskStatus } from '@koda/contracts/entities/workflow';
import type { Principal } from '@koda/contracts/principal';
import type { WriteTx } from '../../db';
import type { TaskRow } from './rows';

export type SyncedField = Exclude<TaskSyncField, 'comment'>;

/** What the board needs from the rest of the Core, and what it offers to the modules around it. */

export interface BoardAgent {
  id: string;
  name: string;
  archived: boolean;
}

export interface BoardAgents {
  get(id: string): BoardAgent | undefined;
  /** Every agent whose name a comment may mention. */
  all(): readonly BoardAgent[];
  /** The agent `'lead'` stands for (L10 §5.11), or null. */
  leadId(): string | null;
}

/** The run behind a tool call, as the policy sees it now (L17 §5.13). */
export interface RunFacts {
  runId: string;
  rootRunId: string;
  agentId: string;
  chainDepth: number;
  mode: EffectiveMode;
  tainted: boolean;
  /** The task a lead's routing run decides about; null for every other run. */
  routesTaskId: string | null;
  /** The task the run works on. Absent or null: none. */
  worksOnTaskId?: string | null;
  /** What the run has read from outside, when it is tainted (L09 §4.3). */
  taintSources?: readonly string[];
  /** How many it created, when `BoardRuns` cannot count them all. */
  tasksCreated?: number;
}

export interface BoardRuns {
  facts(runId: string): RunFacts | undefined;
  /** Tasks this run created with `task_create`. */
  tasksCreated(runId: string): number;
}

/** Parts of a task that other modules own: the tracker (L17 §5.10) and development (§5.5). */
export interface TaskFacets {
  of(
    taskIds: readonly string[],
    detail: boolean,
  ): ReadonlyMap<string, Pick<Task, 'external' | 'development' | 'pushes'>>;
}

export interface LinkedPull {
  taskId: string;
  number: number;
}

/** Which tasks a run, branch or pull request belongs to (L17 §4.1, §5.5). */
export interface TriggerLinks {
  ofRun(runId: string): readonly string[];
  ofBranch(repoId: string, branch: string): readonly string[];
  /** By number, or by head commit when the event names no pull request. */
  ofPull(repoId: string, pull: { number?: number; headSha: string }): readonly LinkedPull[];
  /** Whether another pull request of the task is still open. */
  otherPullOpen(taskId: string, repoId: string, number: number): boolean;
}

/** A change of a task that did not come from its tracker (L17 §5.10.5). */
export interface LocalEdit {
  /** The task after the change. */
  task: TaskRow;
  fields: readonly SyncedField[];
  by: Writer;
}

/** What sends local changes to a tracker. Every method runs in the transaction of the change. */
export interface TaskSyncHooks {
  edited(edit: LocalEdit, tx: WriteTx): void;
  commented(
    comment: { task: TaskRow; eventId: string; text: string; by: Writer },
    tx: WriteTx,
  ): void;
}

export interface TaskFacts {
  id: string;
  key: string;
  stateId: string;
  status: TaskStatus;
  assigneeAgentId: string | null;
}

/** Who writes. `run` is set for a tool call and decides the provenance of what it writes. */
export interface Writer {
  principal: Principal;
  actor: Exclude<TaskActor, { kind: 'external' }>;
  run?: RunFacts;
}

/**
 * Why a task moved. Only `move` by a user may start a run (L17 §4.3); after `reopen` the comment
 * does. `external`: the tracker moved it. `limit`: the start of a run was refused (§5.13).
 */
export type MoveCause =
  'move' | 'reopen' | 'rule' | 'undo' | 'state-removed' | 'external' | 'limit';

/** What moved a task that nobody moved by hand. */
export type MoveVia = NonNullable<TaskEvent['via']>;

export interface TaskChanged {
  /** The task after the change. */
  task: TaskFacts;
  by: Writer;
  /** `lead`: the user asked the lead to decide, so nobody is assigned yet. */
  assignment?: { from: string | null; to: string | null; lead: boolean };
  move?: { from: string; to: string; cause: MoveCause; via?: MoveVia };
  /** `tasks.create { start: true }`. */
  start: boolean;
}

/**
 * What starts and stops runs of a task (L17 §4.3). Every method runs in the transaction of the
 * change, after the row was written, so a run and the reason for it commit together.
 */
export interface TaskRunHooks {
  /** Answers whether it queued a run (`task.assigned.startsRun`). */
  changed(change: TaskChanged, tx: WriteTx): boolean;
  commented(
    comment: {
      task: TaskFacts;
      by: Writer;
      eventId: string;
      mentions: readonly string[];
      /** `reopenAndStart` moved a closed task back. */
      reopened: boolean;
    },
    tx: WriteTx,
  ): void;
  /** The user accepted a suggested branch or pull request (L17 §5.5). */
  linkAccepted(
    link: { taskId: string; repoId: string; kind: 'branch' | 'pull-request'; ref: string },
    tx: WriteTx,
  ): void;
}
