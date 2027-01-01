import { useTranslation } from 'react-i18next';
import { AnimatedNumber, RingProgress, Stat } from '@/design-system/primitives';
import { useQuery, type CoreAutomation } from '@/services';
import { cn } from '@/shared/lib/cn';
import { formatPercent } from '@/shared/lib/format';
import { RunSparkline } from './RunSparkline';

export interface AutomationStatsProps {
  automations: CoreAutomation[];
}

/** Every automation brings its last ten runs, so the last ten of all of them are surely here. */
const LAST_RUNS = 10;
/** More than this many marks are no longer counted at a glance. */
const MOST_MARKS = 16;

const tile = 'flex min-w-0 items-center gap-5';
/** What a mark says in words, where there is room for it. */
const caption = 'text-xs whitespace-nowrap text-fg-muted @max-3xl:hidden';

/** Active · Runs this week · Success rate, as the Core counts them, each with its shape. */
export function AutomationStats({ automations }: AutomationStatsProps) {
  const { t } = useTranslation('automations');
  const { data } = useQuery('automations.overview', {});
  const none = t('stats.noData');
  const total = automations.length;
  const active = automations.filter((automation) => automation.enabled).length;
  const runs = automations.flatMap((automation) => automation.runs);
  return (
    <div className="@container">
      <div className="grid grid-cols-1 gap-x-8 gap-y-5 @lg:grid-cols-3">
        <div className={tile}>
          <Stat
            label={t('stats.active')}
            value={
              data ? (
                <>
                  <AnimatedNumber value={data.active} />{' '}
                  <span className="text-sm font-normal text-fg-muted">
                    {t('stats.activeHint', { total })}
                  </span>
                </>
              ) : (
                none
              )
            }
          />
          {total <= MOST_MARKS ? (
            <span aria-hidden className="flex max-w-24 flex-wrap gap-1">
              {automations.map((automation, index) => (
                <span
                  key={automation.id}
                  className={cn(
                    'size-2 rounded-full',
                    index < active ? 'bg-success-mark' : 'bg-fg-faint/45',
                  )}
                />
              ))}
            </span>
          ) : null}
        </div>
        <div className={tile}>
          <Stat
            label={t('stats.runsWeek')}
            value={data ? <AnimatedNumber value={data.runsThisWeek} /> : none}
          />
          {runs.length > 0 ? (
            <span className="flex flex-col gap-1.5">
              <RunSparkline runs={runs} count={LAST_RUNS} />
              <span aria-hidden className={caption}>
                {t('stats.lastRuns', { count: Math.min(runs.length, LAST_RUNS) })}
              </span>
            </span>
          ) : null}
        </div>
        <div className={tile}>
          <Stat
            label={t('stats.successRate')}
            value={
              data?.successRate === undefined ? (
                none
              ) : (
                <>
                  {formatPercent(data.successRate)}{' '}
                  <span className="text-sm font-normal whitespace-nowrap text-fg-muted @max-3xl:hidden">
                    {t('stats.successHint')}
                  </span>
                </>
              )
            }
          />
          {data?.successRate === undefined ? null : (
            // More is better here, so the ring never warns as it fills.
            <RingProgress
              value={data.successRate}
              size={36}
              strokeWidth={4}
              warnAt={2}
              criticalAt={2}
            />
          )}
        </div>
      </div>
    </div>
  );
}
