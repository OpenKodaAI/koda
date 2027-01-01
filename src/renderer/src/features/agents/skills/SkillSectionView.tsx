import { useTranslation } from 'react-i18next';
import type { Agent, Skill } from '@/domain';
import { AgentAvatar } from '@/design-system/mascots';
import { skillUsers, type LibrarySection } from '../lib/skills';
import { SkillRow } from './SkillRow';

export interface SkillSectionViewProps {
  section: LibrarySection;
  agents: Agent[];
  onOpen: (skill: Skill) => void;
}

/** Plain heading (an agent's avatar and name for its own skills), then its skills. */
export function SkillSectionView({ section, agents, onOpen }: SkillSectionViewProps) {
  const { t } = useTranslation('agents');
  const headingId = `skills-${section.id}`;
  const agent =
    section.kind === 'agent' ? agents.find((item) => item.id === section.agentId) : undefined;

  return (
    <section aria-labelledby={headingId} className="flex flex-col gap-2">
      <header className="flex items-center gap-2.5">
        {agent ? (
          <AgentAvatar agent={agent} size="sm" showStatus={false} animated={false} label={null} />
        ) : null}
        <h2 id={headingId} className="text-sm text-fg-muted">
          {section.kind === 'agent'
            ? (agent?.name ?? section.agentId)
            : t(`skills.sections.${section.kind}`)}
        </h2>
      </header>
      <ul className="-mx-3 grid grid-cols-1 gap-x-6 gap-y-1 @2xl:grid-cols-2 @5xl:grid-cols-3">
        {section.items.map((skill) => {
          // Every agent, or the one in the heading, is the normal case and says nothing.
          const users = section.kind === 'agent' ? agents : skillUsers(skill, agents);
          return (
            <li key={skill.id} className="min-w-0">
              <SkillRow
                skill={skill}
                users={users.length === agents.length ? undefined : users}
                onOpen={() => onOpen(skill)}
              />
            </li>
          );
        })}
      </ul>
    </section>
  );
}
