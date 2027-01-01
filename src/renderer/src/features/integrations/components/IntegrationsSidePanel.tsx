import { useState, useEffect } from 'react';
import type { IntegrationActivityView } from '@/services/integrations';
import { useQuery } from '@/services/data/hooks';
import { useIntegrationViews, useMcpServers } from '@/services/integrations';
import { useAgentViews } from '@/services/agents';
import { legacyEntityId } from '@/services/legacy/fixture-ids';
import { translateMessage } from '@/shared/i18n/translate-message';
import { useTranslation } from 'react-i18next';
import { BrandIcon } from '@/design-system/brands';
import { Button, Stat, StatusDot, Timestamp } from '@/design-system/primitives';
import { useIntegrations } from '../store';
import { ResultGlyph } from './ResultGlyph';

/** Right panel: how much is connected, what needs fixing and the latest tool calls. */
export function IntegrationsSidePanel() {
  const { t } = useTranslation('integrations');
  const integrations = useIntegrationViews().data ?? [];
  const mcp = useMcpServers();
  const servers = mcp.data;
  const agents = useAgentViews().data ?? [];
  const openConnect = useIntegrations((state) => state.openConnect);
  const connected = integrations.filter((item) => item.status !== 'available').length;
  const attention = integrations.flatMap((integration) =>
    integration.accounts
      .filter((account) => account.status !== 'connected')
      .map((account) => ({ integration, account })),
  );
  const brokenServers = servers.filter((server) => server.status === 'error');
  const [recent, setRecent] = useState<Record<string, IntegrationActivityView[]>>({});
  const activity = integrations
    .flatMap((integration) =>
      (recent[integration.id] ?? []).map((item) => ({ ...item, integration })),
    )
    .sort((a, b) => b.at.localeCompare(a.at))
    .slice(0, 8);

  return (
    <div className="flex flex-col gap-6 p-4 text-sm">
      {integrations
        .filter((row) => row.accounts.length)
        .map((row) => (
          <Recent key={row.id} id={row.id} update={setRecent} />
        ))}
      <div className="grid grid-cols-2 gap-3">
        <Stat
          label={t('panel.connected')}
          value={connected}
          hint={t('panel.ofTotal', { total: integrations.length })}
        />
        {mcp.status === 'ready' && !mcp.hasMore ? (
          <Stat
            label={t('panel.mcpServers')}
            value={servers.length}
            hint={t('panel.running', {
              count: servers.filter((s) => s.status === 'running').length,
            })}
          />
        ) : null}
      </div>

      {attention.length + brokenServers.length > 0 ? (
        <section className="flex flex-col gap-2">
          <h2 className="text-2xs font-medium text-fg-muted">{t('panel.attention')}</h2>
          {attention.map(({ integration, account }) => (
            <div key={account.id} className="flex items-center gap-2">
              <StatusDot tone="warning" pulse />
              <BrandIcon brand={integration.brand} size={14} className="text-fg-muted" />
              <span className="min-w-0 flex-1 truncate" title={account.handle}>
                {t('core.attention', { name: integration.name, account: account.handle })}
              </span>
              <Button
                size="sm"
                variant="ghost"
                onClick={() =>
                  account.statusReason?.key === 'integrations.vendor_auth_changed'
                    ? useIntegrations.getState().setMcpDialogOpen(true, integration.id)
                    : openConnect(integration.id, { kind: 'reconnect', accountId: account.id })
                }
              >
                {t(
                  account.statusReason?.key === 'integrations.vendor_auth_changed'
                    ? 'noResults.addMcp'
                    : 'attention.reconnect',
                )}
              </Button>
            </div>
          ))}
          {brokenServers.map((server) => (
            <div key={server.id} className="flex items-center gap-2">
              <StatusDot tone="danger" />
              <span className="min-w-0 flex-1 truncate">
                {t('panel.serverError', { name: server.name })}
              </span>
            </div>
          ))}
        </section>
      ) : null}

      <section className="flex flex-col gap-1">
        <h2 className="pb-1 text-2xs font-medium text-fg-muted">{t('panel.activity')}</h2>
        {activity.map((item) => {
          const agent = agents.find(
            (candidate) => candidate.id === legacyEntityId(item.agentId ?? ''),
          );
          return (
            <div key={item.id} className="flex items-start gap-2 py-1">
              <BrandIcon
                brand={item.integration.brand}
                size={14}
                className="mt-0.5 shrink-0 text-fg-muted"
              />
              <div className="flex min-w-0 flex-1 flex-col">
                <span className="line-clamp-2 text-sm text-fg-secondary">
                  <span className="font-medium text-fg">{agent?.name}</span>{' '}
                  {translateMessage(item.action)}
                </span>
                <Timestamp date={item.at} className="text-xs" />
              </div>
              <ResultGlyph result={item.result} />
            </div>
          );
        })}
      </section>
    </div>
  );
}

function Recent({
  id,
  update,
}: {
  id: string;
  update: React.Dispatch<React.SetStateAction<Record<string, IntegrationActivityView[]>>>;
}) {
  const { data } = useQuery('integrations.listActivity', { integrationId: id, limit: 8 });
  useEffect(() => {
    if (data) update((current) => ({ ...current, [id]: data.items }));
    return () =>
      update((current) => {
        const next = { ...current };
        delete next[id];
        return next;
      });
  }, [id, data, update]);
  return null;
}
