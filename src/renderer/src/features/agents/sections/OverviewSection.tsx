import { useTranslation } from 'react-i18next';
import { Sparkline } from '@/design-system/charts';
import { Stat } from '@/design-system/primitives';
import { formatTokens } from '@/shared/lib/format';
import { useQuery } from '@/services';
import { countText } from '../lib/counts';
import { useDraft } from '../store/draft-context';
import { ActivityTimeline } from './ActivityTimeline';
import { CostStat } from './CostStat';
import { SectionFrame } from './SectionFrame';

/** The week of the agent in four numbers, then what it did. What it does now is in the header. */
export function OverviewSection() {
  const { t, i18n } = useTranslation('agents');
  const agent = useDraft((state) => state.original);
  const stats = agent.stats;
  const usage = useQuery('usage.agentStats', { agentId: agent.coreId }).data;

  return (
    <SectionFrame section="overview" untitled>
      <div className="@container">
        <div className="grid grid-cols-2 gap-x-8 gap-y-6 @2xl:grid-cols-4">
          <Stat label={t('overview.messages')} value={stats?.messages ?? '—'} />
          <Stat label={t('overview.tasksDone')} value={stats?.tasksDone ?? '—'} />
          <Stat
            label={t('overview.tokens')}
            value={countText(usage?.tokensThisWeek ?? null, (value) =>
              formatTokens(value, i18n.language),
            )}
            hint={
              usage?.tokensByDay ? (
                <Sparkline
                  values={usage.tokensByDay}
                  width={112}
                  height={20}
                  area
                  label={t('overview.tokensTrend')}
                />
              ) : undefined
            }
          />
          <CostStat
            label={t('overview.cost')}
            cost={
              usage && {
                billedUsd: usage.billedThisWeekUsd,
                equivalentUsd: usage.equivalentThisWeekUsd,
                partial: usage.costPartial,
              }
            }
          />
        </div>
      </div>
      <ActivityTimeline agentId={agent.coreId} />
    </SectionFrame>
  );
}
