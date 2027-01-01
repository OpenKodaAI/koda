import { useTranslation } from 'react-i18next';
import { Link } from 'react-router';
import type { AgentMood } from '@/domain';
import { isBusyMood, resolveAgentLive, useAgentLiveStore } from '@/shared/agents';
import { Skeleton, Stat } from '@/design-system/primitives';
import { AgentAvatar } from '@/design-system/mascots';
import { formatTokens } from '@/shared/lib/format';
import { useAgentList } from '../store/use-agents';
import { useQuery } from '@/services';
import { CostStat } from '../sections/CostStat';
import { countText } from '../lib/counts';
import { PanelSection } from '../home/PanelSection';

const attention: AgentMood[] = ['waiting', 'error'];

/** Right panel on /agents: who needs you, who is busy, and this week's spend. */
export function TeamPanel() {
  const { t, i18n } = useTranslation('agents');
  const agents = useAgentList();
  const live = useAgentLiveStore((state) => state.live);
  const totals = useQuery('reports.usage', { range: '7d' }).data?.totals;
  if (agents.status !== 'ready') {
    return (
      <div className="flex flex-col gap-3 p-3">
        <Skeleton className="h-16" />
        <Skeleton lines={4} />
      </div>
    );
  }
  const list = agents.data;
  // Group by what each agent is doing now, not by its stored record.
  const now = list.map((agent) => ({ agent, ...resolveAgentLive(agent, live[agent.id]) }));
  const groups: { id: string; agents: typeof now }[] = [
    { id: 'attention', agents: now.filter((entry) => attention.includes(entry.mood)) },
    { id: 'busy', agents: now.filter((entry) => isBusyMood(entry.mood)) },
    {
      id: 'resting',
      agents: now.filter((entry) => !attention.includes(entry.mood) && !isBusyMood(entry.mood)),
    },
  ];

  return (
    <div className="flex flex-col gap-5 p-3">
      <h2 className="px-2 text-sm font-medium">{t('team.title')}</h2>
      <div className="grid grid-cols-2 gap-2">
        <Stat
          className="rounded-lg border border-line bg-surface p-3"
          label={t('team.tokens')}
          value={countText(totals?.tokens ?? null, (value) => formatTokens(value, i18n.language))}
        />
        <CostStat
          className="rounded-lg border border-line bg-surface p-3"
          label={t('team.cost')}
          cost={totals && { ...totals, partial: totals.unpricedRequests > 0 }}
        />
      </div>
      {groups.map((group) =>
        group.agents.length === 0 ? null : (
          <PanelSection
            key={group.id}
            title={t(`team.groups.${group.id}`)}
            count={group.agents.length}
          >
            <ul className="flex flex-col">
              {group.agents.map(({ agent, mood, activity }) => (
                <li key={agent.id}>
                  <Link
                    to={`/agents/${agent.id}`}
                    className="flex items-center gap-2.5 rounded-md px-2 py-1.5 hover:bg-hover"
                  >
                    <AgentAvatar agent={agent} size="md" label={null} ringClassName="ring-canvas" />
                    <span className="flex min-w-0 flex-1 flex-col">
                      <span className="truncate text-sm">{agent.name}</span>
                      <span className="truncate text-xs text-fg-muted">
                        {activity ?? t(`common:mood.${mood}`)}
                      </span>
                    </span>
                  </Link>
                </li>
              ))}
            </ul>
          </PanelSection>
        ),
      )}
    </div>
  );
}
