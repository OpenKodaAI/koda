import { useTranslation } from 'react-i18next';
import type { ReactNode } from 'react';
import type { Skill } from '@/domain';
import { Switch } from '@/design-system/primitives';
import { cn } from '@/shared/lib/cn';
import { SkillIcon } from '../skills/SkillIcon';

export interface AgentSkillRowProps {
  skill: Pick<Skill, 'name' | 'title' | 'description' | 'missingTools'>;
  /** Opens the skill in the editor; without it the title is plain text. */
  onOpen?: () => void;
  /** Library skills: on/off for this agent. Own skills have no switch. */
  enabled?: boolean;
  onEnabledChange?: (enabled: boolean) => void;
  /** Accessible name of the switch. */
  switchLabel?: string;
  /** Extra control at the end (e.g. remove), instead of a switch. */
  trailing?: ReactNode;
}

/** One skill in the agent editor: title, one line of "when to use", and a switch. */
export function AgentSkillRow({
  skill,
  onOpen,
  enabled,
  onEnabledChange,
  switchLabel,
  trailing,
}: AgentSkillRowProps) {
  const off = enabled === false;
  const { t } = useTranslation('agents');
  return (
    <li className="flex min-h-14 items-center gap-4 px-4 py-2.5">
      <SkillIcon
        skill={skill}
        className={cn('size-4.5 shrink-0', off ? 'text-fg-faint' : 'text-fg-secondary')}
      />
      <div className="flex min-w-0 flex-1 flex-col">
        {onOpen ? (
          <button
            type="button"
            onClick={onOpen}
            className={cn(
              'self-start truncate rounded-xs text-left text-sm font-medium outline-none hover:underline hover:underline-offset-2 focus-visible:ring-2 focus-visible:ring-ring',
              off ? 'text-fg-secondary' : 'text-fg',
            )}
          >
            {skill.title}
          </button>
        ) : (
          <span
            className={cn('truncate text-sm font-medium', off ? 'text-fg-secondary' : 'text-fg')}
          >
            {skill.title}
          </span>
        )}
        <span className="truncate text-xs text-fg-muted">{skill.description}</span>
        {!!skill.missingTools?.length && (
          <span className="text-xs text-fg-secondary">
            {t('transfer.missingTools', { tools: skill.missingTools.join(', ') })}
          </span>
        )}
      </div>
      {onEnabledChange ? (
        <Switch
          checked={enabled ?? false}
          aria-label={switchLabel ?? skill.title}
          onCheckedChange={onEnabledChange}
        />
      ) : null}
      {trailing}
    </li>
  );
}
