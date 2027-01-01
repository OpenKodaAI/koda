import type { Checkout } from '@/services/code';

/** What waits for the user comes first, then what runs on its own, then the rest. */
const ORDER: Checkout['status'][] = ['needs-you', 'failed', 'working', 'done', 'idle'];

/** The worktrees a card has room for, by how much they matter now, and how many are left out. */
export function firstWorktrees<T extends Pick<Checkout, 'status'>>(
  trees: readonly T[],
  room: number,
) {
  const shown = [...trees]
    .sort((a, b) => ORDER.indexOf(a.status) - ORDER.indexOf(b.status))
    .slice(0, room);
  return { shown, more: trees.length - shown.length };
}

/** Lines changed in every worktree together, or nothing when all are clean. */
export function changedLines(worktrees: readonly Pick<Checkout, 'added' | 'removed'>[]) {
  const added = worktrees.reduce((sum, tree) => sum + tree.added, 0);
  const removed = worktrees.reduce((sum, tree) => sum + tree.removed, 0);
  return added || removed ? { added, removed } : undefined;
}
