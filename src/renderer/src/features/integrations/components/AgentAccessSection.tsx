import { Shield, ShieldCheck } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import type { Agent, Integration } from '@/domain';
import { AgentAvatar } from '@/design-system/mascots';
import { IconButton, Menu, MenuCheckboxItem, Select } from '@/design-system/primitives';
import type { IntegrationGrantView } from '@/services/integrations';
import { accessFor, changeIntegration } from '../lib/commands';
import { KODA_TARGET } from '@/services/target';
import { DrawerSection } from './DrawerSection';

export interface AgentAccessSectionProps {
  integration: Integration;
  agents: Agent[];
  grants: IntegrationGrantView[];
}

/** One agent per row with its access; whether it asks first is behind the shield. */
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
      <ul className="flex flex-col">
        {agents.map((agent) => {
          const access = accessFor(grants, agent.id);
          const off = access.access === 'off';
          return (
            <li key={agent.id} className="flex min-h-12 items-center gap-3">
              <AgentAvatar
                agent={agent}
                size="md"
                showStatus={false}
                animated={false}
                label={null}
              />
              <span className="min-w-0 flex-1 truncate text-base">{agent.name}</span>
              {off ? null : (
                <Menu
                  align="end"
                  trigger={
                    <IconButton
                      size="sm"
                      label={t('drawer.rulesFor', { name: agent.name })}
                      title={access.askFirst ? t('drawer.askFirst') : undefined}
                    >
                      {access.askFirst ? (
                        <ShieldCheck strokeWidth={1.75} />
                      ) : (
                        <Shield strokeWidth={1.75} className="opacity-50" />
                      )}
                    </IconButton>
                  }
                >
                  <MenuCheckboxItem
                    checked={access.askFirst}
                    onCheckedChange={(askFirst) => save(access, { askFirst })}
                  >
                    {t('drawer.askFirst')}
                  </MenuCheckboxItem>
                  {access.askFirst && KODA_TARGET !== 'pwa' ? (
                    <MenuCheckboxItem
                      checked={access.replyInPlace}
                      onCheckedChange={(replyInPlace) => save(access, { replyInPlace })}
                    >
                      {t('common:guardrails.reply_in_place_risk', { agent: agent.name })}
                    </MenuCheckboxItem>
                  ) : null}
                </Menu>
              )}
              <Select
                variant="plain"
                size="sm"
                value={access.access}
                onValueChange={(value) => save(access, { access: value })}
                options={options}
                aria-label={t('drawer.accessFor', { name: agent.name })}
              />
            </li>
          );
        })}
      </ul>
    </DrawerSection>
  );
}
