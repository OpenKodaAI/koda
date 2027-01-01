import type { IssueView } from '@koda/contracts/entities/forge';
import type { TaskDevelopment } from '@koda/contracts/entities/tasks';
import type { WorkServices } from '@koda/contracts/rpc/connection-service';
import type { WorkEvents, WriteTx } from '../../db';
import type { TaskRow, TaskRunHooks, TriggerLinks } from '../board';
import { consumeDevelopment, followChecks } from './consume';
import { consumeIssues, createImported, importedTask } from './issues';
import type { DevelopmentDeps } from './ports';
import { codeFacets, refresh, triggerLinks } from './projection';
import { developmentServices } from './service';
import { linked, linksOf, pullRef, tasksOf } from './store';

/** Branches, pull requests and issues behind tasks (L17 §5.5, §5.10.2). It starts no run. */
export type * from './ports';

export interface DevelopmentModule {
  services: Pick<
    NonNullable<WorkServices['tasks']>,
    'createBranch' | 'importIssue' | 'rebuildDevelopment'
  >;
  links: Omit<TriggerLinks, 'ofRun'>;
  linkAccepted: TaskRunHooks['linkAccepted'];
  facets(taskIds: readonly string[]): ReadonlyMap<string, Pick<TaskDevelopment, 'branch' | 'pull'>>;
  /** Registers `task-dev` and `task-issues`; call it before the rules follow the same events. */
  follow(events: WorkEvents): () => void;
  issues: {
    find(repoId: string, number: number): TaskRow | undefined;
    create(
      tx: WriteTx,
      issue: IssueView,
      input: { repoId: string; assignee: string | null },
    ): TaskRow;
  };
  /** Tasks a pull request belongs to. */
  tasksOfPull(repoId: string, number: number): string[];
}

export function createDevelopment(deps: DevelopmentDeps): DevelopmentModule {
  return {
    services: developmentServices(deps),
    links: triggerLinks(deps),
    linkAccepted({ taskId, ...link }, tx) {
      if (!linksOf(tx, taskId).some((row) => row.ref === link.ref && row.kind === link.kind))
        return;
      linked(deps, tx, taskId, link);
      refresh(deps, tx, taskId);
    },
    facets: (taskIds) => codeFacets(deps, taskIds),
    follow(events) {
      consumeDevelopment(deps, events);
      const stops = [consumeIssues(deps, events), followChecks(deps)];
      return () => {
        for (const stop of stops) stop();
      };
    },
    issues: {
      find: (repoId, number) => importedTask(deps, repoId, number),
      create: (tx, issue, input) => createImported(deps, tx, issue, input),
    },
    tasksOfPull: (repoId, number) => tasksOf(deps.db, pullRef(repoId, number)),
  };
}
