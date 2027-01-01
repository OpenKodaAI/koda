import { expect, it } from 'vitest';
import { changedLines, firstWorktrees } from './project-card';

it('puts the worktree that waits for the user first and counts what does not fit', () => {
  const trees = (['idle', 'working', 'done', 'needs-you'] as const).map((status) => ({ status }));
  const { shown, more } = firstWorktrees(trees, 3);
  expect(shown.map((tree) => tree.status)).toEqual(['needs-you', 'working', 'done']);
  expect(more).toBe(1);
  expect(firstWorktrees([], 3)).toEqual({ shown: [], more: 0 });
});

it('adds up the changes of every worktree and stays quiet when all are clean', () => {
  expect(
    changedLines([
      { added: 3, removed: 0 },
      { added: 4, removed: 2 },
    ]),
  ).toEqual({ added: 7, removed: 2 });
  expect(changedLines([{ added: 0, removed: 0 }])).toBeUndefined();
});
