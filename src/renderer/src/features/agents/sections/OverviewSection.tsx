import { ChartNoAxesColumn, type LucideIcon } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { conceptIcons } from '@/design-system/icons';
import { Stat } from '@/design-system/primitives';
import { Sparkline } from '@/design-system/charts';
import { formatTokens } from '@/shared/lib/format';
import { useQuery } from '@/services';
import { CostStat } from './CostStat';
import { countText } from '../lib/counts';
import type { EditorSection } from '../lib/sections';
import { useDraft } from '../store/draft-context';
import { ActivityTimeline } from './ActivityTimeline';
import { CurrentActivity } from './CurrentActivity';
import { SectionFrame } from './SectionFrame';

export interface OverviewSectionProps {
  onSelectSection: (section: EditorSection) => void;
}

export function OverviewSection({ onSelectSection }: OverviewSectionProps) {
  const { t, i18n } = useTranslation('agents');
  const agent = useDraft((state) => state.original);
  const stats = agent.stats;
  const usage = useQuery('usage.agentStats', { agentId: agent.coreId }).data;
  const cell = 'min-w-0 bg-surface p-4';

  return (
    <SectionFrame section="overview">
      <CurrentActivity agent={agent} onSelectSection={onSelectSection} />
      <div className="@container">
        {/* One frame for the week; the gaps are its hairlines. */}
        <div className="grid grid-cols-2 gap-px overflow-hidden rounded-lg border border-line bg-line @2xl:grid-cols-4">
          <Stat
            className={cell}
            label={<StatLabel icon={conceptIcons.chat}>{t('overview.messages')}</StatLabel>}
            value={stats?.messages ?? '—'}
          />
          <Stat
            className={cell}
            label={<StatLabel icon={conceptIcons.task}>{t('overview.tasksDone')}</StatLabel>}
            value={stats?.tasksDone ?? '—'}
          />
          <Stat
            className={cell}
            label={<StatLabel icon={ChartNoAxesColumn}>{t('overview.tokens')}</StatLabel>}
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
            className={cell}
            label={<StatLabel icon={conceptIcons.spend}>{t('overview.cost')}</StatLabel>}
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

function StatLabel({ icon: Icon, children }: { icon: LucideIcon; children: string }) {
  return (
    <span data-stat-label className="flex items-center gap-1.5">
      <Icon aria-hidden strokeWidth={1.75} className="size-3.5 shrink-0" />
      <span className="truncate">{children}</span>
    </span>
  );
}
