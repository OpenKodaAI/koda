import { describe, expect, it } from 'vitest';
import type { PullRequest, Worktree } from '@/domain';
import { pullWorktree, worktreePull } from './worktree-pull';

const pr = (number: number, sourceBranch: string) => ({ number, sourceBranch }) as PullRequest;
const wt = (id: string, branch: string, pullRequestNumber?: number) =>
  ({ id, branch, pullRequestNumber }) as Worktree;

describe('worktreePull', () => {
  const pulls = [pr(412, 'feature/a'), pr(409, 'fix/b')];

  it('prefers the linked PR number over the branch', () => {
    expect(worktreePull(pulls, wt('w', 'fix/b', 412))?.number).toBe(412);
  });

  it('falls back to the branch name', () => {
    expect(worktreePull(pulls, wt('w', 'fix/b'))?.number).toBe(409);
    expect(worktreePull(pulls, wt('w', 'nope'))).toBeUndefined();
  });

  it('R4057: matches a fork by number only, because its branch belongs to another repository', () => {
    const fork = { ...pr(413, 'fix/b'), fork: true };
    expect(worktreePull([fork, ...pulls], wt('w', 'fix/b'))?.number).toBe(409);
    expect(worktreePull([fork], wt('w', 'fix/b'))).toBeUndefined();
    expect(worktreePull([fork], wt('w', 'pull/413', 413))?.number).toBe(413);
    expect(pullWorktree([wt('w', 'fix/b')], fork)).toBeUndefined();
    expect(pullWorktree([wt('w', 'fix/b'), wt('own', 'pull/413', 413)], fork)?.id).toBe('own');
  });

  it('finds the worktree of a PR both ways', () => {
    const worktrees = [wt('one', 'other', 412), wt('two', 'fix/b')];
    expect(pullWorktree(worktrees, pulls[0])?.id).toBe('one');
    expect(pullWorktree(worktrees, pulls[1])?.id).toBe('two');
    expect(pullWorktree(worktrees, pr(1, 'x'))).toBeUndefined();
  });
});
