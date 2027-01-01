/** What the primary button in the commit panel does next. */
export type CommitStage = 'stage' | 'commit' | 'push' | 'create-pr' | 'view-pr' | 'clean';

export interface CommitFlowInput {
  stagedCount: number;
  unstagedCount: number;
  /** Local commits not on the remote yet. */
  ahead: number;
  /** The branch already has a pull request. */
  hasPullRequest: boolean;
  /** Core reports a pushed branch. */
  pushed: boolean;
  fork?: boolean;
}

/**
 * The stateful primary action: Stage files → Commit → Push → Create PR.
 * Staged work wins over everything, then unpushed commits, then opening a pull request for a
 * freshly pushed branch; leftover unstaged files come next, and finally the existing PR.
 */
export function commitStage(input: CommitFlowInput): CommitStage {
  if (input.stagedCount > 0) return 'commit';
  if (!input.fork && input.ahead > 0) return 'push';
  if (!input.fork && input.pushed && !input.hasPullRequest) return 'create-pr';
  if (input.unstagedCount > 0) return 'stage';
  if (input.hasPullRequest) return 'view-pr';
  return 'clean';
}
