import { useTranslation } from 'react-i18next';
import type { Agent, Integration } from '@/domain';
import { AgentAvatar } from '@/design-system/mascots';
import { SegmentedControl, Switch } from '@/design-system/primitives';
import type { IntegrationGrantView } from '@/services/integrations';
import { accessFor, changeIntegration } from '../lib/commands';
import { KODA_TARGET } from '@/services/target';
import { DrawerSection } from './DrawerSection';
import { roleLabel } from '@/shared/lib/role-label';

export interface AgentAccessSectionProps {
  integration: Integration;
  agents: Agent[];
  grants: IntegrationGrantView[];
}

/** Per-agent access level (Off / Read / Read & write) and "Ask before acting". */
export function AgentAccessSection({ integration, agents, grants }: AgentAccessSectionProps) {
  const { t } = useTranslation('integrations');
  const save = (grant: IntegrationGrantView, patch: Partial<IntegrationGrantView>) => {
    const { agentId, access, askFirst } = grant;
    void changeIntegration('integrations.setAgentAccess', {
      id: integration.id,
      agentId,
      access,
      askFirst,
      ...patch,
    });
  };
  const options: { value: IntegrationGrantView['access']; label: string }[] = [
    { value: 'off', label: t('access.off') },
    { value: 'read', label: t('access.read') },
    { value: 'write', label: t('access.write') },
  ];

  return (
    <DrawerSection title={t('drawer.agents')}>
      <ul className="flex flex-col divide-y divide-line">
        {agents.map((agent) => {
          const access = accessFor(grants, agent.id);
          const off = access.access === 'off';
          const askId = `ask-${integration.id}-${agent.id}`;
          return (
            <li key={agent.id} className="flex flex-col gap-1.5 py-2">
              <div className="flex items-center gap-2.5">
                <AgentAvatar
                  agent={agent}
                  size="md"
                  showStatus={false}
                  animated={false}
                  label={null}
                />
                <span className="flex min-w-0 flex-1 flex-col">
                  <span className="truncate text-sm font-medium">{agent.name}</span>
                  <span className="truncate text-xs text-fg-muted">{roleLabel(agent.role)}</span>
                </span>
                <SegmentedControl
                  size="sm"
                  value={access.access}
                  onValueChange={(value) => save(access, { access: value })}
                  options={options}
                  aria-label={t('drawer.accessFor', { name: agent.name })}
                />
              </div>
              {!off ? (
                <div className="flex items-center justify-between pl-11.5">
                  <label htmlFor={askId} className="text-xs text-fg-muted">
                    {t('drawer.askFirst')}
                  </label>
                  <Switch
                    id={askId}
                    size="sm"
                    checked={access.askFirst}
                    onCheckedChange={(checked) => save(access, { askFirst: checked })}
                  />
                </div>
              ) : null}
              {!off && access.askFirst && KODA_TARGET !== 'pwa' ? (
                <label className="flex items-center justify-between gap-2 pl-11.5 text-xs text-fg-muted">
                  {t('common:guardrails.reply_in_place_risk', { agent: agent.name })}
                  <Switch
                    size="sm"
                    checked={access.replyInPlace}
                    onCheckedChange={(replyInPlace) => save(access, { replyInPlace })}
                  />
                </label>
              ) : null}
            </li>
          );
        })}
      </ul>
    </DrawerSection>
  );
}
