import type { StoredEvent, WorkEvents, WriteTx } from '../../db';
import type { DevelopmentDeps } from './ports';
import { refresh } from './projection';
import { resolveBranch, resolvePull } from './resolve';
import { pullRef, tasksOf } from './store';

const EVENTS = [
  'git.branch_created',
  'pr.opened',
  'pr.updated',
  'pr.ready_for_review',
  'pr.review_requested',
  'pr.review_submitted',
  'pr.merged',
  'pr.closed',
  'checks.completed',
] as const;

type Event = StoredEvent<(typeof EVENTS)[number]>;

/** The tasks an event is about, after it linked what it names. */
function tasksOfEvent(deps: DevelopmentDeps, tx: WriteTx, event: Event): string[] {
  if (event.name === 'git.branch_created') {
    const { repoId, branch: name, worktreeId, createdByKoda: byKoda } = event.payload;
    return resolveBranch(deps, tx, { repoId, name, worktreeId, byKoda });
  }
  const { repoId, number, headSha } = event.payload;
  const numbers = number === undefined ? deps.forge.pullsAt(repoId, headSha) : [number];
  return numbers.flatMap((n) => {
    const pull = deps.forge.pull(repoId, n);
    return pull ? resolvePull(deps, tx, pull) : [];
  });
}

/**
 * The consumer `task-dev`. It is registered before the rules, so a branch or a pull request is
 * linked by the time its own event may move the task.
 */
export function consumeDevelopment(deps: DevelopmentDeps, events: WorkEvents): void {
  events.consume({
    name: 'task-dev',
    events: EVENTS,
    handle(event, tx) {
      for (const taskId of new Set(tasksOfEvent(deps, tx, event))) refresh(deps, tx, taskId);
    },
    rebuild: (tx) => rebuild(deps, tx),
  });
}

/** Checks that still run fire nothing, so nobody stores that; the task shows it all the same. */
export function followChecks(deps: DevelopmentDeps): () => void {
  return deps.domainBus.on('checks.updated', ({ repoId, number, headSha }) => {
    const numbers = number === undefined ? deps.forge.pullsAt(repoId, headSha) : [number];
    const tasks = new Set(numbers.flatMap((n) => tasksOf(deps.db, pullRef(repoId, n))));
    if (tasks.size > 0)
      deps.db.write((tx) => {
        for (const taskId of tasks) refresh(deps, tx, taskId);
      });
  });
}

/** Reads every branch and pull request again (`tasks.rebuildDevelopment`). It moves no task. */
export function rebuild(deps: DevelopmentDeps, tx: WriteTx): void {
  for (const { id, repoId, branch } of deps.projects.taskTrees())
    resolveBranch(deps, tx, { repoId, name: branch, worktreeId: id, byKoda: true });
  for (const pull of deps.forge.pulls()) resolvePull(deps, tx, pull);
  const tasks = tx.conn
    .prepare(
      `select task_id from task_link_suggestions where state = 'accepted'
       union select task_id from task_development`,
    )
    .pluck();
  for (const taskId of tasks.all() as string[]) refresh(deps, tx, taskId);
}
