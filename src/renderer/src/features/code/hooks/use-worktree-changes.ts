import { useMemo } from 'react';
import type { KodaOutputs } from '../../../domain';
import { commitStage } from '../lib/commit-flow';

export type WorktreeChanges = ReturnType<typeof useWorktreeChanges>;

export function useWorktreeChanges(
  state: KodaOutputs['code']['sourceControl'],
  hasPullRequest: boolean,
  fork: boolean,
) {
  return useMemo(() => {
    const staged = state.changes.filter((change) => change.staged);
    const unstaged = state.changes.filter((change) => !change.staged);
    const stage = commitStage({
      stagedCount: staged.length,
      unstagedCount: unstaged.length,
      ahead: state.ahead,
      pushed: state.pushed === true && state.branch !== state.baseBranch,
      hasPullRequest,
      fork,
    });
    return { staged, unstaged, stage };
  }, [state, hasPullRequest, fork]);
}
