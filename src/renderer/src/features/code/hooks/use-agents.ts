import { useMemo } from 'react';
import type { Agent } from '@/domain';
import { useAgentViews } from '@/services';

/** All agents, indexed by id and by lower-case name (reviewers are listed by name). */
export function useAgents(): {
  byId: Map<string, Agent>;
  byName: Map<string, Agent>;
  list: Agent[];
} {
  const agents = useAgentViews();
  return useMemo(() => {
    const list = agents.data ?? [];
    return {
      list,
      byId: new Map(list.map((agent) => [agent.id, agent])),
      byName: new Map(list.map((agent) => [agent.name.toLowerCase(), agent])),
    };
  }, [agents.data]);
}
