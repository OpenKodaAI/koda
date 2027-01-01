import { useMemo } from 'react';
import type { AvatarAgent } from '@/design-system/mascots';
import { legacyEntityId, usePagedQuery } from '@/services';

/** Avatars of the agents `agents.list` serves, by contract id (for `search.query` hits). */
export function useSearchAgents(): ReadonlyMap<string, AvatarAgent> {
  const { items } = usePagedQuery('agents.list', {});
  return useMemo(
    () =>
      new Map(
        items.map((agent) => [
          agent.id,
          {
            id: legacyEntityId(agent.id),
            name: agent.name,
            mascot: agent.mascot,
            mood: agent.mood,
          },
        ]),
      ),
    [items],
  );
}
