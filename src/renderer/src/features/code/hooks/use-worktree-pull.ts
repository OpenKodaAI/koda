import { useEffect } from 'react';
import { useQuery, type PagedQueryResult } from '@/services';
import { pullInput, useOpenPulls, type Checkout } from '@/services/code';
import { worktreePull } from '../lib/worktree-pull';

function unresolvedList(lists: PagedQueryResult<unknown>[]) {
  const failure = lists.find(
    (list) => list.error || list.status === 'error' || list.status === 'unavailable',
  );
  if (failure) return failure;
  const waiting = lists.find(
    (list) => list.status === 'loading' || list.refetching || list.hasMore,
  );
  return waiting && { ...waiting, status: 'loading' as const };
}

export function useWorktreePull(worktree: Checkout) {
  const { repoId, pullRequestNumber } = worktree;
  const { items, open, draft } = useOpenPulls(repoId);
  const linked = useQuery('code.getPull', pullInput(repoId, pullRequestNumber ?? 0), {
    enabled: !!pullRequestNumber,
  });
  const pull = (pullRequestNumber ? linked.data : undefined) ?? worktreePull(items, worktree);
  const lists = [open, draft];
  // A matching branch settles View immediately. Creation requires both lists to be complete.
  const next =
    pullRequestNumber || pull
      ? undefined
      : lists.find((list) => list.status === 'ready' && list.hasMore && !list.error);
  const fetchNext = !next?.refetching && next?.fetchNext;
  useEffect(() => {
    if (fetchNext) void fetchNext();
  }, [fetchNext, next?.items]);
  const unresolved = pull ? undefined : pullRequestNumber ? linked : unresolvedList(lists);
  return { pull, unresolved };
}
