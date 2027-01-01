import { useTranslation } from 'react-i18next';
import type { Agent, Skill } from '@/domain';
import { skillUsers } from '../lib/skills';

/** The quiet meta line of a skill: "Global · used by 5 agents", "Only Rune", "Built-in · …". */
export function useSkillMeta(agents: Agent[]) {
  const { t } = useTranslation('agents');
  return (skill: Skill): string => {
    if (skill.scope === 'agent') {
      const owner = agents.find((agent) => agent.id === skill.agentId);
      return t('skills.meta.only', { name: owner?.name ?? skill.agentId });
    }
    const users = skillUsers(skill, agents).length;
    const usage =
      users === agents.length
        ? t('skills.meta.everyone')
        : t('skills.meta.usedBy', { count: users });
    return `${t(skill.source === 'built-in' ? 'skills.meta.builtIn' : 'skills.meta.global')} · ${usage}`;
  };
}
