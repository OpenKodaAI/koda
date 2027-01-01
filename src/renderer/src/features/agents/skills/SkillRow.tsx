import { useTranslation } from 'react-i18next';
import type { Agent, Skill } from '@/domain';
import { AgentStack } from '@/design-system/mascots';
import { SkillTile } from './SkillTile';

export interface SkillRowProps {
  skill: Skill;
  /** The agents that have it on, when that is not every agent; nothing for the normal case. */
  users?: Agent[];
  onOpen: () => void;
}

/** A library card: what the skill makes, its title and when to use it. The whole card opens it. */
export function SkillRow({ skill, users, onOpen }: SkillRowProps) {
  const { t } = useTranslation('agents');
  return (
    <div className="relative flex h-full min-w-0 items-start gap-3.5 rounded-xl border border-line bg-surface p-4 transition-colors duration-(--duration-fast) hover:border-line-strong hover:bg-hover">
      <SkillTile skill={skill} />
      <div className="flex min-w-0 flex-1 flex-col gap-0.5">
        <button
          type="button"
          onClick={onOpen}
          className="truncate text-left text-base font-medium text-fg outline-none after:absolute after:inset-0 after:rounded-xl focus-visible:after:outline-2 focus-visible:after:outline-ring"
        >
          {skill.title}
        </button>
        <span className="line-clamp-2 text-sm text-fg-secondary">{skill.description}</span>
        {users ? (
          <span className="flex items-center gap-2 pt-1.5 text-xs text-fg-muted">
            {users.length > 0 ? (
              <AgentStack
                agents={users.map(({ name, mascot }) => ({ name, mascot }))}
                max={5}
                size="xs"
                label={null}
                ringClassName="ring-surface"
              />
            ) : null}
            {t('skills.meta.usedBy', { count: users.length })}
          </span>
        ) : null}
      </div>
    </div>
  );
}
