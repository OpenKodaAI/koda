import { useTranslation } from 'react-i18next';
import type { Agent, Integration } from '@/domain';
import { AgentAvatar } from '@/design-system/mascots';
import { useQuery } from '@/services/data/hooks';
import { legacyEntityId } from '@/services/legacy/fixture-ids';
import { translateMessage } from '@/shared/i18n/translate-message';
import { ComingSoon, Skeleton, Timestamp } from '@/design-system/primitives';
import { DrawerSection } from './DrawerSection';
import { ResultGlyph } from './ResultGlyph';

export interface ActivitySectionProps {
  integration: Integration;
  agents: Agent[];
}

/** Last five tool calls made through the integration. */
export function ActivitySection({ integration, agents }: ActivitySectionProps) {
  const { t } = useTranslation('integrations');
  const { data, status, refetch, error } = useQuery('integrations.listActivity', {
    integrationId: integration.id,
    limit: 5,
  });
  if (status === 'loading') return <Skeleton lines={2} />;
  if (!data) return <ComingSoon errorKey={error?.code} onRetry={refetch} />;
  const items = data.items;

  return (
    <DrawerSection title={t('drawer.activity')}>
      {items.length === 0 ? (
        <p className="rounded-lg border border-dashed border-line px-3 py-4 text-center text-xs text-fg-muted">
          {t('drawer.noActivity')}
        </p>
      ) : (
        <ul className="flex flex-col">
          {items.map((item) => {
            const agent = agents.find(
              (candidate) => candidate.id === legacyEntityId(item.agentId ?? ''),
            );
            return (
              <li key={item.id} className="flex min-h-9 items-center gap-2 text-sm">
                {agent ? (
                  <AgentAvatar agent={agent} size="sm" showStatus={false} animated={false} />
                ) : null}
                <span className="shrink-0 font-medium">{agent?.name}</span>
                <span
                  className="min-w-0 flex-1 truncate text-fg-secondary"
                  title={translateMessage(item.action)}
                >
                  {translateMessage(item.action)}
                </span>
                <Timestamp date={item.at} className="text-xs" />
                <ResultGlyph result={item.result} />
              </li>
            );
          })}
        </ul>
      )}
    </DrawerSection>
  );
}
