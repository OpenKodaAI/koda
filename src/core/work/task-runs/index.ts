import type { WorkServices } from '@koda/contracts/rpc/connection-service';
import type { TaskDevelopment } from '@koda/contracts/entities/tasks';
import type { Principal } from '@koda/contracts/principal';
import type { WorkEvents, WriteTx } from '../../db';
import type { TaskRunHooks } from '../board';
import { runHooks } from './hooks';
import type { TaskRunDeps } from './ports';
import { isWork, recorded } from './records';
import { ensureRunning, taskRunServices } from './service';
import { consumeRunEnds, retryTakeOvers } from './settle';
import { runFacets } from './view';

/** Runs of tasks (L17 §4.3, §5.3): the only place that starts, stops and follows them. */
export type * from './ports';

export interface TaskRunsModule {
  services: Pick<NonNullable<WorkServices['tasks']>, 'start' | 'stop'>;
  hooks: Pick<TaskRunHooks, 'changed' | 'commented'>;
  /** `development.run` of each task that ever had one (§4.4). */
  facets(taskIds: readonly string[]): ReadonlyMap<string, NonNullable<TaskDevelopment['run']>>;
  /** The tasks a run works on; the lead's search and an ordinary message work on none. */
  tasksOfRun(runId: string): string[];
  /** Starts the assignee for a person unless it works already or the task is not ready for it. */
  ensure(tx: WriteTx, taskId: string, principal: Principal): void;
  /** The vault was unlocked or a provider answered: what waited for a model goes on. */
  modelsChanged(): void;
  /** Registers the consumer `task-runs`; call it before the events start. */
  follow(events: WorkEvents): void;
}

export function createTaskRuns(deps: TaskRunDeps): TaskRunsModule {
  return {
    services: taskRunServices(deps),
    hooks: runHooks(deps),
    facets: (taskIds) => runFacets(deps, taskIds),
    tasksOfRun(runId) {
      const run = deps.engine.run(runId);
      if (run?.taskId && isWork(run)) return [run.taskId];
      const row = recorded(deps.db, runId);
      return row ? [row.taskId] : [];
    },
    ensure: (tx, taskId, principal) => ensureRunning(deps, tx, taskId, principal),
    modelsChanged: () => {
      retryTakeOvers(deps);
    },
    follow: (events) => consumeRunEnds(deps, events),
  };
}
