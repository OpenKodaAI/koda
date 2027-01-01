import { useEffect, useMemo } from 'react';
import {
  usePagedQuery,
  useQuery,
  type AgentView,
  type CoreAutomation,
  type CoreAutomationDetail,
  useAgentViews,
} from '@/services';

/** The Core's automations for the screens (L18 §3.1, L30 §5.9 row 11). Nothing here keeps a copy. */

export const LIST_INPUT = { limit: 200 } as const;

export const automationInput = (id: string) => ({ id: id as CoreAutomation['id'] });

/** Every automation: the pages follow each other, because the tabs and their counts need all. */
export function useAutomationList() {
  const { status, items, hasMore, fetchNext, refetch, refetching, error } = usePagedQuery(
    'automations.list',
    LIST_INPUT,
  );
  useEffect(() => {
    if (status === 'ready' && hasMore && !refetching && !error) void fetchNext();
  }, [status, hasMore, refetching, error, fetchNext, items]);
  return { status, automations: items, complete: !hasMore, refetch, error };
}

/** One automation or routine with its address and its next times. */
export const useAutomation = (id: string) => useQuery('automations.get', automationInput(id));

export type AutomationDetail = CoreAutomationDetail;

const NO_AGENTS: AgentView[] = [];

/** The agents by the id that the Core uses in a row. */
export function useAgentDirectory() {
  const { data, status } = useAgentViews();
  const agents = data ?? NO_AGENTS;
  const byId = useMemo(
    () => new Map(agents.map((agent) => [agent.coreId as string, agent])),
    [agents],
  );
  return { agents, byId, ready: status !== 'loading' };
}
