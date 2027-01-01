import { useIntegrationViews, type McpServerView } from '@/services/integrations';
import { useIntegrations } from '../store';

export function isManaged(server: Partial<Pick<McpServerView, 'origin' | 'accountId'>>) {
  return server.origin === 'integration' || !!server.accountId;
}

export function useServerOwner(accountId?: string) {
  const query = useIntegrationViews();
  const integration =
    query.status === 'ready'
      ? query.data?.find((item) => item.accounts.some((account) => account.id === accountId))
      : undefined;
  const account = integration?.accounts.find((item) => item.id === accountId);
  if (!integration || !account) return { query };
  const alternative =
    !integration.available || account.statusReason?.key === 'integrations.vendor_auth_changed';
  const manage = () => useIntegrations.getState().openDrawer(integration.id, account.id);
  const reconnect = () => {
    const state = useIntegrations.getState();
    if (alternative) state.setMcpDialogOpen(true, integration.id);
    else state.openConnect(integration.id, { kind: 'reconnect', accountId: account.id });
  };
  return { query, owner: { integration, account, manage, reconnect, alternative } };
}
