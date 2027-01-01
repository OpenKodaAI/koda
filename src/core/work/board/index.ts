import type { WorkServices } from '@koda/contracts/rpc/connection-service';
import type { Task, TaskEvent } from '@koda/contracts/entities/tasks';
import type { WorkEvents, WriteTx } from '../../db';
import type { WorkTools } from '../../tools';
import { feedTask } from './announce';
import { applyChange, type TaskChange } from './change';
import type { BoardCtx, TaskBoardDeps } from './context';
import { createTask, type NewTask } from './create';
import { doneBy } from './done';
import {
  externalComments,
  newestComments,
  upstreamState,
  writeEvent,
  type EventRow,
  type NewEvent,
} from './history';
import { externalReads, externalWrites, type ExternalReads, type ExternalWrites } from './external';
import type { TaskRunHooks, TaskSyncHooks, Writer } from './ports';
import { taskDetail } from './queries';
import { requireTask, taskReads, type TaskReads, type TaskRow } from './rows';
import { consumeRules, endWaits } from './rules';
import { taskServices } from './service';
import { taskWrites, type TaskToolWrites } from './tool-writes';
import { taskTools } from './tools';
import { workflowServices } from './workflow';

/** Tasks, their history and the workflow that moves them (L17). It starts no run. */
export type { TaskBoardDeps } from './context';
export { agentWriter, systemWriter, writerOf } from './context';
export { OWNER, provenanceAfter } from './provenance';
export type { Move, SyncColumns, TaskChange } from './change';
export type { NewTask } from './create';
export type { EventRow, NewEvent } from './history';
export type { PushState, UnsentComment } from './external';
export { trackerLabels } from './labels';
export { firstOf, isClosed, requireState, statesInOrder, type StateRow } from './states';
export { keyOf, type TaskReads, type TaskRow } from './rows';
export type * from './ports';

/**
 * The only way another module changes a task. Each call joins the caller's transaction and names
 * its writer, so provenance, version, feed and events are decided here for everybody.
 */
export interface TaskWrites {
  create(tx: WriteTx, input: NewTask, writer: Writer): TaskRow;
  edit(tx: WriteTx, taskId: string, change: TaskChange, writer: Writer): TaskRow;
  /** Adds a history entry that changes no field. */
  log(tx: WriteTx, taskId: string, event: NewEvent, writer: Writer): EventRow;
  /** Returns the tasks that wait for a run which is over to where they were (§5.4). */
  endWaits(tx: WriteTx, isOver: (runId: string) => boolean): void;
  external: ExternalWrites;
}

export interface TaskBoard {
  writes: TaskWrites;
  reads: TaskReads & {
    detail(taskId: string): Task;
    /** The newest ones, in the order they were written. */
    comments(taskId: string, limit: number): TaskEvent[];
    externalComments(taskId: string): string[];
    upstreamState(taskId: string): 'open' | 'closed';
    external: ExternalReads;
    /** When each task that the agent finished since then was finished (L10 §5.6.3). */
    doneBy(agentId: string, since: number): number[];
  };
  services: Pick<WorkServices, 'tasks' | 'workflow'>;
  tools: Pick<WorkTools, 'task_create' | 'task_update' | 'task_comment' | 'task_list' | 'task_get'>;
  /** The same writes for a run that is not here, with what is known about it (§3.4). */
  asAgent: TaskToolWrites;
  /** Registers the consumer `task-rules`; call it before the events start. */
  follow(events: WorkEvents): void;
  /** Connects the module that starts and stops runs of a task. There is one. */
  attachRuns(hooks: TaskRunHooks): void;
  /** Connects the module that sends local changes to a tracker. There is one. */
  attachSync(hooks: TaskSyncHooks): void;
}

export function createTaskBoard(deps: TaskBoardDeps): TaskBoard {
  const ctx: BoardCtx = { ...deps, runHooks: undefined };
  const asAgent = taskWrites(ctx);
  return {
    writes: {
      create: (tx, input, writer) => createTask(ctx, tx, input, writer),
      edit: (tx, taskId, change, writer) =>
        applyChange(ctx, tx, requireTask(tx, taskId), change, writer),
      log(tx, taskId, event, writer) {
        const row = writeEvent(ctx, tx, taskId, writer, event);
        feedTask(ctx, tx, taskId);
        return row;
      },
      endWaits: (tx, isOver) => {
        endWaits(ctx, tx, isOver);
      },
      external: externalWrites(ctx),
    },
    reads: {
      ...taskReads(deps.db),
      external: externalReads(deps.db),
      detail: (taskId) => taskDetail(ctx, taskId),
      comments: (taskId, limit) => newestComments(deps.db, taskId, limit),
      externalComments: (taskId) => externalComments(deps.db, taskId),
      upstreamState: (taskId) => upstreamState(deps.db, taskId),
      doneBy: (agentId, since) => doneBy(deps.db, agentId, since),
    },
    services: { tasks: taskServices(ctx), workflow: workflowServices(ctx) },
    tools: taskTools(ctx, asAgent),
    asAgent,
    follow: (events) => consumeRules(ctx, events),
    attachRuns(hooks) {
      ctx.runHooks = hooks;
    },
    attachSync(hooks) {
      ctx.syncHooks = hooks;
    },
  };
}
