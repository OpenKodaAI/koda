import { Users } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import type { Agent } from '@/domain';
import { AgentAvatar } from '@/design-system/mascots';
import { Combobox, ControlRow } from '@/design-system/primitives';
import { roleLabel } from '@/shared/lib/role-label';
import type { SkillPlacement } from '../lib/skills';

export interface SkillScopeFieldProps {
  value: SkillPlacement;
  onChange: (value: SkillPlacement) => void;
  agents: Agent[];
  /** What is missing, once someone tried to save. */
  error?: string;
}

const EVERYONE = '__everyone';

/** Who can use the skill: every agent or one of them, in one list. */
export function SkillScopeField({ value, onChange, agents, error }: SkillScopeFieldProps) {
  const { t } = useTranslation('agents');
  const label = t('skills.editor.scope');
  return (
    <ControlRow
      title={label}
      description={error ? <span className="text-danger">{error}</span> : undefined}
      control={
        <Combobox
          variant="plain"
          aria-label={label}
          invalid={Boolean(error)}
          value={value.scope === 'agent' ? value.agentId : EVERYONE}
          onValueChange={(next) =>
            onChange(next === EVERYONE ? { scope: 'global' } : { scope: 'agent', agentId: next })
          }
          placeholder={t('skills.editor.pickAgent')}
          searchPlaceholder={t('skills.editor.searchAgents')}
          emptyText={t('skills.editor.noAgents')}
          className="-mr-3"
          options={[
            {
              value: EVERYONE,
              label: t('skills.scope.global'),
              icon: <Users strokeWidth={1.75} className="size-4" />,
            },
            ...agents.map((agent) => ({
              value: agent.id,
              label: agent.name,
              description: roleLabel(agent.role),
              icon: (
                <AgentAvatar
                  agent={agent}
                  size="md"
                  showStatus={false}
                  animated={false}
                  label={null}
                />
              ),
              triggerIcon: (
                <AgentAvatar
                  agent={agent}
                  size="sm"
                  showStatus={false}
                  animated={false}
                  label={null}
                />
              ),
            })),
          ]}
        />
      }
    />
  );
}
