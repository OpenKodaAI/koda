import { describe, expect, it } from 'vitest';
import { commitStage, type CommitFlowInput } from './commit-flow';

const input = (overrides: Partial<CommitFlowInput> = {}): CommitFlowInput => ({
  stagedCount: 0,
  unstagedCount: 0,
  ahead: 0,
  hasPullRequest: false,
  pushed: false,
  ...overrides,
});

describe('commitStage', () => {
  it('offers Commit while anything is staged, even with unpushed commits', () => {
    expect(commitStage(input({ stagedCount: 2, unstagedCount: 3, ahead: 2 }))).toBe('commit');
  });

  it('offers Push when local commits are ahead', () => {
    expect(commitStage(input({ ahead: 1, unstagedCount: 2 }))).toBe('push');
  });

  it('offers Create PR after pushing a branch without one', () => {
    expect(commitStage(input({ pushed: true, unstagedCount: 1 }))).toBe('create-pr');
    expect(commitStage(input({ pushed: true, hasPullRequest: true }))).toBe('view-pr');
  });

  it('offers Stage when only unstaged changes remain', () => {
    expect(commitStage(input({ unstagedCount: 3 }))).toBe('stage');
  });

  it('falls back to the existing PR, then to clean', () => {
    expect(commitStage(input({ hasPullRequest: true }))).toBe('view-pr');
    expect(commitStage(input())).toBe('clean');
  });
});

it('L20 AC 42: never pushes a fork, even when its branch coincides with a local name', () => {
  expect(commitStage(input({ fork: true, ahead: 1, hasPullRequest: true }))).toBe('view-pr');
  expect(commitStage(input({ fork: true, ahead: 1, unstagedCount: 3 }))).toBe('stage');
  expect(commitStage(input({ fork: true, pushed: true }))).toBe('clean');
});
