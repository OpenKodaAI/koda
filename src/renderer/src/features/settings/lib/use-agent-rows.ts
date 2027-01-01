import { useMemo } from 'react';
import { coreEntityId, useAgentViews, type AgentView } from '@/services';

export interface AgentRow {
  /** The id the Core knows (screens use a short one on the web target). */
  id: `agt_${string}`;
  view: AgentView;
}

/** Every agent that is not archived, with the id that rules, hosts and budgets store. */
export function useAgentRows(): AgentRow[] | undefined {
  const { data } = useAgentViews();
  return useMemo(
    () =>
      data
        ?.filter((view) => view.state !== 'archived')
        .map((view) => ({ id: coreEntityId('agt', view.id) as AgentRow['id'], view })),
    [data],
  );
}
