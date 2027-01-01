import type { WriteTx } from '../../db';
import { branchRef, addLink, pullRef, suggest, tasksOf } from './store';
import { keysIn, namedTasks, TASKS_PER_PULL } from './names';
import type { DevelopmentDeps, PullFacts } from './ports';

/**
 * Finds the tasks of a branch or a pull request (L17 §5.5). A name alone links only what the user
 * or Koda made: anybody can write `koda-7` in a title, so everything else is a question.
 */

const taskIdOf = (deps: DevelopmentDeps, key: number) => deps.board.reads.byNumber(key)?.id;

export function resolveBranch(
  deps: DevelopmentDeps,
  tx: WriteTx,
  branch: { repoId: string; name: string; worktreeId?: string | undefined; byKoda: boolean },
): string[] {
  const link = branchRef(branch.repoId, branch.name);
  const known = tasksOf(tx, link);
  if (known.length > 0) return known;
  const tree = branch.worktreeId ? deps.projects.tree(branch.worktreeId) : undefined;
  if (tree?.taskId && deps.board.reads.find(tree.taskId)) {
    addLink(deps, tx, tree.taskId, link, 'branch');
    return tasksOf(tx, link);
  }
  for (const key of keysIn(branch.name)) {
    const taskId = taskIdOf(deps, key);
    if (taskId === undefined) continue;
    if (branch.byKoda) addLink(deps, tx, taskId, link, 'branch');
    else suggest(deps, tx, taskId, link, 'branch');
  }
  return tasksOf(tx, link);
}

export function resolvePull(deps: DevelopmentDeps, tx: WriteTx, pull: PullFacts): string[] {
  const link = pullRef(pull.repoId, pull.number);
  const known = tasksOf(tx, link);
  if (known.length > 0) return known;
  // The branch of a fork has a name in another repository: it says nothing about one here.
  if (!pull.fork) {
    const tree = pull.worktreeId ? deps.projects.tree(pull.worktreeId) : undefined;
    const byBranch = tree?.taskId
      ? [tree.taskId]
      : tasksOf(tx, branchRef(pull.repoId, pull.sourceBranch));
    const tasks = byBranch.filter((id) => deps.board.reads.find(id)).slice(0, TASKS_PER_PULL);
    for (const taskId of tasks) addLink(deps, tx, taskId, link, 'branch');
    if (tasks.length > 0) return tasksOf(tx, link);
  }
  const named = namedTasks({ branch: pull.sourceBranch, title: pull.title, body: pull.body });
  if (!named) return [];
  const own = !pull.fork && (pull.byKoda || deps.forge.isOwn(pull.repoId, pull.author));
  for (const key of named.keys) {
    const taskId = taskIdOf(deps, key);
    if (taskId === undefined) continue;
    if (own) addLink(deps, tx, taskId, link, named.foundIn);
    else suggest(deps, tx, taskId, link, named.foundIn);
  }
  return tasksOf(tx, link);
}
