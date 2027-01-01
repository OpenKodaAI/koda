import { motion } from 'motion/react';
import { useTranslation } from 'react-i18next';
import { useDates } from '@/shared/preferences';
import { Link } from 'react-router';
import { AgentAvatar } from '@/design-system/mascots';
import { listItem, stagger, useVariants } from '@/design-system/motion';
import { useQuery, type AgentView, type CoreAutomation } from '@/services';
import { cn } from '@/shared/lib/cn';
import { useNow } from '@/shared/live';
import { formatNextRun } from '../lib/stats';

export interface UpcomingStripProps {
  automations: CoreAutomation[];
  agents: Map<string, AgentView>;
}

/** The next five runs that the Core has planned, soonest on the left. */
export function UpcomingStrip({ automations, agents }: UpcomingStripProps) {
  const { t } = useTranslation('automations');
  const dates = useDates();
  const now = useNow();
  const { data } = useQuery('automations.upcoming', { count: 5 });
  const { data: overview } = useQuery('automations.overview', {});
  const byId = new Map(automations.map((row) => [row.id, row]));
  // A routine of an agent has its own screen; the strip links to automations.
  const runs = (data ?? []).flatMap(({ automationId, at }) => {
    const automation = byId.get(automationId);
    return automation ? [{ automation, at: new Date(at) }] : [];
  });
  const parent = useVariants(stagger());
  const item = useVariants(listItem);

  return (
    <section aria-labelledby="automations-upcoming" className="flex flex-col gap-2">
      <h2 id="automations-upcoming" className="text-xs font-medium text-fg-muted">
        {t('upcoming.title')}
      </h2>
      {!data ? null : runs.length === 0 ? (
        <p className="py-2 text-sm text-fg-muted">{t('upcoming.none')}</p>
      ) : (
        <motion.ol
          variants={parent}
          initial="hidden"
          animate="visible"
          className="grid grid-cols-3 sm:grid-cols-5"
        >
          {runs.map(({ automation, at }) => {
            const agent = agents.get(automation.agentId ?? '');
            return (
              <motion.li
                key={`${automation.id}-${at.getTime()}`}
                variants={item}
                className={cn(
                  // The line runs between the mascots, never behind them: no disc to mask it.
                  'relative min-w-0 px-1 max-sm:nth-3:after:hidden max-sm:nth-[n+4]:hidden',
                  'before:absolute before:top-[17px] before:right-[calc(50%+22px)] before:left-0 before:h-px before:bg-line first:before:hidden',
                  'after:absolute after:top-[17px] after:right-0 after:left-[calc(50%+22px)] after:h-px after:bg-line last:after:hidden',
                )}
              >
                <Link
                  to={`/automations/${automation.id}`}
                  className="group flex min-w-0 flex-col items-center gap-1.5 rounded-lg px-2 pb-2 text-center outline-none hover:bg-hover focus-visible:outline-2 focus-visible:outline-ring"
                >
                  {agent ? (
                    <AgentAvatar agent={agent} size="md" showStatus={false} animated={false} />
                  ) : (
                    <span aria-hidden className="size-[34px]" />
                  )}
                  <span className="text-sm font-medium text-fg tabular">
                    {formatNextRun(at.toISOString(), t, now)}
                  </span>
                  <span className="w-full truncate text-xs text-fg-secondary">
                    {automation.name}
                  </span>
                  <span className="text-2xs text-fg-muted tabular">
                    {dates.words(at, { weekday: 'short' })} {dates.time(at)}
                  </span>
                </Link>
              </motion.li>
            );
          })}
        </motion.ol>
      )}
      {overview?.missedWhileOff ? (
        <p className="text-xs text-fg-muted">
          {t('upcoming.needsRunning')}{' '}
          <Link to="/settings/automations" className="underline underline-offset-2">
            {t('upcoming.keepRunning')}
          </Link>
        </p>
      ) : null}
    </section>
  );
}
