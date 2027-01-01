import { useEffect } from 'react';
import { usePagedQuery, type OutputOf } from '@/services';

export type ComputerAction = OutputOf<'computer.sessions.frames'>['items'][number];

/** The newest action of a session, in words: what a picture shows for a person who sees none. */
export function useLastAction(computerSessionId: string): ComputerAction | undefined {
  const actions = usePagedQuery('computer.sessions.frames', {
    computerSessionId: computerSessionId as `cus_${string}`,
  });
  const { hasMore, fetchNext } = actions;
  const count = actions.items.length;
  useEffect(() => {
    // Oldest first, so the newest is on the last page.
    if (hasMore) void fetchNext();
  }, [hasMore, count, fetchNext]);
  return hasMore ? undefined : actions.items.at(-1);
}
