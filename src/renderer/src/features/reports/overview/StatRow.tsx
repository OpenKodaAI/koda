import { useTranslation } from 'react-i18next';
import { chartSeries } from '@/design-system/tokens';
import type { UsageReport } from '@/services';
import { pointTokens, sparkValues } from '../lib/report-utils';
import { useFormatters } from '../lib/use-formatters';
import { StatCard } from './StatCard';

export interface StatRowProps {
  report: UsageReport;
  animationKey: string;
}

/** Tokens · Requests · Cache hit rate (the billed total leads the spend card above). */
export function StatRow({ report, animationKey }: StatRowProps) {
  const { t } = useTranslation('reports');
  const f = useFormatters();
  const { totals, series } = report;
  const vsPrevious = t(`stats.vs.${report.range}`);

  return (
    <div className="grid gap-x-12 gap-y-8 @2xl:grid-cols-3">
      <StatCard
        label={t('stats.tokens')}
        value={totals.tokens}
        format={f.tokens}
        trend={totals.trend.tokens}
        hint={vsPrevious}
        spark={sparkValues(series, pointTokens)}
        sparkColor={chartSeries[0]}
        animationKey={animationKey}
      />
      <StatCard
        label={t('stats.requests')}
        value={totals.requests}
        format={f.count}
        trend={totals.trend.requests}
        hint={t('stats.activeAgents', { count: totals.activeAgents })}
        spark={sparkValues(series, (p) => p.requests)}
        sparkColor={chartSeries[3]}
        animationKey={animationKey}
      />
      <StatCard
        label={t('stats.cacheHit')}
        value={totals.cacheHitRate}
        format={f.percent}
        hint={t('stats.cacheHint')}
        spark={sparkValues(
          series,
          (p) => p.cachedTokens / Math.max(1, p.cachedTokens + p.inputTokens),
        )}
        sparkColor={chartSeries[1]}
        animationKey={animationKey}
      />
    </div>
  );
}
