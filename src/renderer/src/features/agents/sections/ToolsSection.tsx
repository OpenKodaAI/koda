import { McpAgentSwitch } from '@/features/integrations';
import { ArrowUpRight, Plus } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { Link } from 'react-router';
import type { AgentToolGrant } from '@/domain';
import { BrandIcon } from '@/design-system/brands';
import { ComingSoon, Skeleton, StatusDot } from '@/design-system/primitives';
import { useIntegrationViews, useMcpServers } from '@/services/integrations';
import { useDraft } from '../store/draft-context';
import { ToolGrantHeadings, ToolGrantRow } from '../common/ToolGrantRow';
import { SectionFrame } from './SectionFrame';
import { McpServerIcon } from '../common/McpServerIcon';

const serverTone = { running: 'success', stopped: 'neutral', error: 'danger' } as const;

export function ToolsSection() {
  const { t } = useTranslation('agents');
  const tools = useDraft((state) => state.draft.tools);
  const set = useDraft((state) => state.set);
  const integrations = useIntegrationViews();
  const servers = useMcpServers();
  const list = integrations.data ?? [];
  const byId = new Map(list.map((integration) => [integration.id, integration]));
  const connected = list.filter((integration) => integration.status !== 'available');
  const available = list.filter((integration) => integration.status === 'available');

  // Grants for connected integrations (or every grant while the catalog is empty), plus a default
  // "off" grant for connected integrations the agent has never used.
  const rows: AgentToolGrant[] = [
    ...tools.filter(
      (grant) => list.length === 0 || byId.get(grant.integrationId)?.status !== 'available',
    ),
    ...connected
      .filter((integration) => !tools.some((grant) => grant.integrationId === integration.id))
      .map((integration) => ({
        integrationId: integration.id,
        access: 'off' as const,
        requiresApproval: true,
      })),
  ];
  const change = (next: AgentToolGrant) =>
    set(
      'tools',
      tools.some((grant) => grant.integrationId === next.integrationId)
        ? tools.map((grant) => (grant.integrationId === next.integrationId ? next : grant))
        : [...tools, next],
    );

  return (
    <SectionFrame section="tools">
      {integrations.status === 'unavailable' || integrations.status === 'error' ? (
        <ComingSoon errorKey={integrations.error?.code} onRetry={integrations.refetch} />
      ) : integrations.status !== 'ready' ? (
        <Skeleton lines={4} />
      ) : (
        <div className="@container">
          <ToolGrantHeadings />
          <div className="divide-y divide-line rounded-lg border border-line bg-surface">
            {rows.map((grant) => {
              const integration = byId.get(grant.integrationId);
              return (
                <ToolGrantRow
                  key={grant.integrationId}
                  grant={grant}
                  onChange={change}
                  name={integration?.name}
                  brand={integration?.brand}
                  account={
                    integration && integration.accounts.length > 1
                      ? t('tools.accounts', { count: integration.accounts.length })
                      : integration?.account
                  }
                  warning={
                    integration?.status === 'needs-attention'
                      ? t('tools.needsAttention')
                      : undefined
                  }
                />
              );
            })}
          </div>
        </div>
      )}
      <Link
        to="/integrations"
        className="-mt-3 flex items-center gap-3 rounded-lg border border-dashed border-line px-3 py-2.5 text-sm text-fg-secondary transition-colors duration-(--duration-fast) outline-none hover:border-line-strong hover:bg-hover hover:text-fg focus-visible:outline-2 focus-visible:outline-ring"
      >
        <Plus aria-hidden strokeWidth={1.75} className="mx-1 size-4 shrink-0" />
        <span className="flex-1">
          {available.length > 0
            ? t('tools.moreAvailable', { count: available.length })
            : t('tools.connectMore')}
        </span>
        <span className="flex items-center gap-2">
          {available.slice(0, 6).map((integration) => (
            <BrandIcon
              key={integration.id}
              brand={integration.brand}
              size={16}
              label={null}
              className="text-fg-muted"
            />
          ))}
        </span>
        <ArrowUpRight aria-hidden strokeWidth={1.75} className="size-4 shrink-0 text-fg-muted" />
      </Link>

      <div className="flex flex-col gap-2">
        <h3 className="text-sm font-medium">{t('tools.mcp')}</h3>
        {servers.status === 'error' || servers.status === 'unavailable' ? (
          <ComingSoon errorKey={servers.error?.code} onRetry={servers.refetch} />
        ) : servers.status === 'loading' ? (
          <Skeleton lines={2} />
        ) : servers.data.length === 0 ? (
          <p className="rounded-lg border border-dashed border-line px-3 py-4 text-center text-sm text-fg-muted">
            {t('tools.noMcp')}
          </p>
        ) : (
          <div className="divide-y divide-line rounded-lg border border-line bg-surface">
            {(servers.data ?? []).map((server) => (
              <div key={server.id} className="flex min-h-13 items-center gap-3 px-3 py-2">
                <McpServerIcon name={server.name} />
                <div className="flex min-w-0 flex-1 flex-col">
                  <span className="truncate text-sm">{server.name}</span>
                  <span
                    className={
                      server.status === 'error'
                        ? 'flex min-w-0 items-center gap-1.5 text-xs text-danger'
                        : 'flex min-w-0 items-center gap-1.5 text-xs text-fg-muted'
                    }
                  >
                    <StatusDot tone={server.starting ? 'warning' : serverTone[server.status]} />
                    <span className="truncate">
                      {server.starting
                        ? t('integrations:core.starting')
                        : t(`tools.server.${server.status}`)}
                      {server.toolCount > 0
                        ? ` · ${t('tools.toolCount', { count: server.toolCount })}`
                        : null}
                    </span>
                  </span>
                </div>
                <McpAgentSwitch
                  id={server.id}
                  name={server.name}
                  enabled={server.enabled}
                  starting={server.starting}
                  managed={server.origin === 'integration'}
                />
              </div>
            ))}
          </div>
        )}
      </div>
    </SectionFrame>
  );
}
