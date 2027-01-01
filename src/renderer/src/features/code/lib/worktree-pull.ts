import type { PullRequest, Worktree, KodaOutputs } from '../../../domain';

type Branch = Pick<
  KodaOutputs['code']['getRepo']['worktrees'][number],
  'branch' | 'pullRequestNumber'
>;
type Source = Pick<PullRequest, 'number' | 'sourceBranch' | 'fork'>;

/**
 * The pull request a worktree belongs to. The workspace links them by number;
 * when it does not, the PR whose source branch is the worktree's branch. A PR from
 * a fork can only be linked by number: its branch belongs to another repository.
 */
export function worktreePull<T extends Source>(
  pulls: readonly T[] | undefined,
  worktree: Branch | undefined,
): T | undefined {
  if (!pulls || !worktree) return undefined;
  return worktree.pullRequestNumber
    ? pulls.find((pr) => pr.number === worktree.pullRequestNumber)
    : pulls.find((pr) => !pr.fork && pr.sourceBranch === worktree.branch);
}

/** The worktree checked out for a pull request, if any. */
export function pullWorktree(
  worktrees: readonly Worktree[] | undefined,
  pr: Source | undefined,
): Worktree | undefined {
  if (!worktrees || !pr) return undefined;
  return worktrees.find((w) =>
    w.pullRequestNumber
      ? w.pullRequestNumber === pr.number
      : !pr.fork && w.branch === pr.sourceBranch,
  );
}
