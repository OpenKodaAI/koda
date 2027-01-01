import { useTranslation } from 'react-i18next';
import type { Agent } from '@/domain';
import { AgentAvatar } from '@/design-system/mascots';
import { Combobox, SegmentedControl } from '@/design-system/primitives';
import { roleLabel } from '@/shared/lib/role-label';
import type { SkillPlacement } from '../lib/skills';

export interface SkillScopeFieldProps {
  value: SkillPlacement;
  onChange: (value: SkillPlacement) => void;
  agents: Agent[];
  /** Error key for the agent picker (inside `skills.errors`). */
  error?: string;
}

/** Who can use the skill: every agent (library) or one agent, picked with its avatar. */
export function SkillScopeField({ value, onChange, agents, error }: SkillScopeFieldProps) {
  const { t } = useTranslation('agents');
  const options = agents.map((agent) => ({
    value: agent.id,
    label: agent.name,
    description: roleLabel(agent.role),
    icon: <AgentAvatar agent={agent} size="md" showStatus={false} animated={false} label={null} />,
    triggerIcon: (
      <AgentAvatar agent={agent} size="sm" showStatus={false} animated={false} label={null} />
    ),
  }));

  return (
    <div role="group" aria-labelledby="skill-scope-label" className="flex flex-col gap-1.5">
      <span id="skill-scope-label" className="text-sm font-medium text-fg-secondary">
        {t('skills.editor.scope')}
      </span>
      <div className="flex flex-wrap items-center gap-2">
        <SegmentedControl
          value={value.scope}
          onValueChange={(scope) =>
            onChange(
              scope === 'global' ? { scope } : { scope, agentId: value.agentId ?? agents[0]?.id },
            )
          }
          aria-label={t('skills.editor.scope')}
          options={[
            { value: 'global', label: t('skills.scope.global') },
            { value: 'agent', label: t('skills.scope.agent') },
          ]}
        />
        {value.scope === 'agent' ? (
          <Combobox
            value={value.agentId}
            onValueChange={(agentId) => onChange({ scope: 'agent', agentId })}
            options={options}
            placeholder={t('skills.editor.pickAgent')}
            searchPlaceholder={t('skills.editor.searchAgents')}
            emptyText={t('skills.editor.noAgents')}
            aria-label={t('skills.editor.agent')}
            invalid={Boolean(error)}
            className="w-56"
          />
        ) : null}
      </div>
      <p className={error ? 'text-xs text-danger' : 'text-xs text-fg-muted'}>
        {error
          ? t(`skills.errors.${error}`)
          : value.scope === 'global'
            ? t('skills.editor.scopeGlobalHint')
            : t('skills.editor.scopeAgentHint', {
                name: agents.find((agent) => agent.id === value.agentId)?.name ?? '…',
              })}
      </p>
    </div>
  );
}
