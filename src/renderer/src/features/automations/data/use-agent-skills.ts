import { useMemo } from 'react';
import type { Agent, Skill } from '@/domain';
import { coreEntityId, usePagedQuery } from '@/services';

/** Skills an agent can load: library skills it hasn't switched off, plus its own. */
export function skillsForAgent(skills: readonly Skill[], agent: Agent | undefined): Skill[] {
  if (!agent) return skills.filter((skill) => skill.scope === 'global');
  const own = coreEntityId('agt', agent.id);
  return skills.filter((skill) =>
    skill.scope === 'agent' ? skill.agentId === own : !agent.disabledSkills.includes(skill.id),
  );
}

/** The skill library, narrowed to what `agent` can use. */
export function useAgentSkills(agent: Agent | undefined): Skill[] {
  const { items } = usePagedQuery('skills.list', { limit: 500 });
  return useMemo(() => skillsForAgent(items, agent), [items, agent]);
}
