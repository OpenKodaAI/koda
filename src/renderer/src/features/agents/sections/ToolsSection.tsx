import { McpAgentSwitch } from '@/features/integrations';
import { ArrowUpRight, Plus } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { Link } from 'react-router';
import { BrandIcon } from '@/design-system/brands';
import { ComingSoon, Fold, Skeleton, StatusDot } from '@/design-system/primitives';
import { useMcpServers } from '@/services/integrations';
import { McpServerIcon } from '../common/McpServerIcon';
import { ToolGrantRow } from '../common/ToolGrantRow';
import { useConnectedGrants } from '../common/use-connected-grants';
import { useDraft } from '../store/draft-context';
import { SectionFrame } from './SectionFrame';

const serverTone = { running: 'success', stopped: 'neutral', error: 'danger' } as const;
/** As many logos as say "and more" without filling the line. */
const LOGOS = 6;

/** The connected apps with what the agent may do in each, then the servers it can use. */
export function ToolsSection() {
  const { t } = useTranslation('agents');
  const tools = useDraft((state) => state.draft.tools);
  const set = useDraft((state) => state.set);
  const { rows, change, integrations } = useConnectedGrants(tools, (next) => set('tools', next));
  const servers = useMcpServers();
  const available = (integrations.data ?? []).filter((item) => item.status === 'available');

  return (
    <SectionFrame section="tools">
      {integrations.status === 'unavailable' || integrations.status === 'error' ? (
        <ComingSoon errorKey={integrations.error?.code} onRetry={integrations.refetch} />
      ) : integrations.status !== 'ready' ? (
        <Skeleton lines={4} />
      ) : (
        <div className="flex flex-col">
          {rows.map((row) => (
            <ToolGrantRow key={row.grant.integrationId} {...row} onChange={change} />
          ))}
          <Link
            to="/integrations"
            className="group -mx-3 flex min-h-13 items-center gap-3 rounded-xl px-3 text-base text-fg-muted transition-colors duration-(--duration-fast) hover:bg-hover hover:text-fg"
          >
            <span className="flex size-6 shrink-0 items-center justify-center">
              <Plus aria-hidden strokeWidth={1.75} className="size-4.5" />
            </span>
            <span className="flex-1">{t('tools.connectMore')}</span>
            <span className="flex items-center gap-2.5 opacity-50 grayscale transition-[opacity,filter] duration-(--duration-base) group-hover:opacity-100 group-hover:grayscale-0 max-sm:hidden">
              {available.slice(0, LOGOS).map((integration) => (
                <BrandIcon key={integration.id} brand={integration.brand} size={16} label={null} />
              ))}
            </span>
            <ArrowUpRight aria-hidden strokeWidth={1.75} className="size-4 shrink-0" />
          </Link>
        </div>
      )}

      {servers.status === 'ready' && servers.data.length === 0 ? null : (
        <Fold
          level={3}
          title={t('tools.mcp')}
          value={servers.status === 'ready' ? servers.data.length : undefined}
          defaultOpen
          className="gap-0"
        >
          {servers.status === 'error' || servers.status === 'unavailable' ? (
            <ComingSoon errorKey={servers.error?.code} onRetry={servers.refetch} />
          ) : servers.status === 'loading' ? (
            <Skeleton lines={2} />
          ) : (
            servers.data.map((server) => (
              <div key={server.id} className="flex min-h-13 items-center gap-3">
                <McpServerIcon name={server.name} />
                <div className="flex min-w-0 flex-1 flex-col">
                  <span className="truncate text-base">{server.name}</span>
                  <span className="flex min-w-0 items-center gap-2 text-sm text-fg-muted">
                    <StatusDot tone={server.starting ? 'warning' : serverTone[server.status]} />
                    <span className="truncate">
                      {[
                        server.starting
                          ? t('integrations:core.starting')
                          : t(`tools.server.${server.status}`),
                        server.toolCount > 0
                          ? t('tools.toolCount', { count: server.toolCount })
                          : null,
                      ]
                        .filter(Boolean)
                        .join(' · ')}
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
            ))
          )}
        </Fold>
      )}
    </SectionFrame>
  );
}
