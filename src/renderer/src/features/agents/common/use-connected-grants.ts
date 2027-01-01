import type { AgentToolGrant } from '@/domain';
import { useIntegrationViews } from '@/services/integrations';
import { useTranslation } from 'react-i18next';
import type { ToolGrantRowProps } from './ToolGrantRow';

/** One connected app and what the agent may do in it; an app it never used is off. */
export type ConnectedGrant = Omit<ToolGrantRowProps, 'onChange'> & { brand: string };

/** The apps that are connected, each with the grant of one agent. */
export function useConnectedGrants(
  tools: AgentToolGrant[],
  save: (tools: AgentToolGrant[]) => void,
) {
  const { t } = useTranslation('agents');
  const integrations = useIntegrationViews();
  const list = integrations.data ?? [];
  const rows = list
    .filter((integration) => integration.status !== 'available')
    .map((integration): ConnectedGrant => {
      const saved = tools.find((grant) => grant.integrationId === integration.id);
      return {
        grant: saved ?? {
          integrationId: integration.id,
          access: 'off',
          requiresApproval: true,
        },
        name: integration.name,
        brand: integration.brand,
        account:
          integration.accounts.length > 1
            ? t('tools.accounts', { count: integration.accounts.length })
            : integration.account,
        ...(integration.status === 'needs-attention' ? { warning: t('tools.needsAttention') } : {}),
      };
    });
  return {
    rows,
    loading: integrations.status === 'loading',
    integrations,
    change: (next: AgentToolGrant) =>
      save(
        tools.some((grant) => grant.integrationId === next.integrationId)
          ? tools.map((grant) => (grant.integrationId === next.integrationId ? next : grant))
          : [...tools, next],
      ),
  };
}
