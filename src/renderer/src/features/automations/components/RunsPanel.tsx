import { History, RotateCcw, Timer } from 'lucide-react';
import { AnimatePresence, motion } from 'motion/react';
import { useState, type CSSProperties } from 'react';
import { useTranslation } from 'react-i18next';
import {
  Button,
  EmptyState,
  InfoTip,
  RingProgress,
  Skeleton,
  toast,
} from '@/design-system/primitives';
import { conceptIcons } from '@/design-system/icons';
import { listItem, useVariants } from '@/design-system/motion';
import { runCommand, type usePagedQuery } from '@/services';
import { useNow } from '@/shared/live';
import { useDates } from '@/shared/preferences';
import { translateMessage } from '@/shared/i18n/translate-message';
import { formatCost, formatDuration, formatPercent } from '@/shared/lib/format';
import type { AutomationDetail } from '../data/use-automations';
import { average, successRate } from '../lib/stats';
import { RunHeadings } from './RunHeadings';
import { RunItem } from './RunItem';
import { whenWidth } from './run-columns';

const Spend = conceptIcons.spend;

export type RunsQuery = ReturnType<typeof usePagedQuery<'automations.runs'>>;

export interface RunsPanelProps {
  automation: AutomationDetail;
  query: RunsQuery;
}

/** Figures of the runs that are listed, then the history, newest first, a page at a time. */
export function RunsPanel({ automation, query }: RunsPanelProps) {
  const { t, i18n } = useTranslation('automations');
  const [open, setOpen] = useState<string | null>(null);
  const item = useVariants(listItem);
  const dates = useDates();
  const now = useNow();
  const { items: runs, hasMore, status, error } = query;
  const rate = successRate(runs);
  const time = average(runs, (run) => run.durationSeconds);
  const cost = average(runs, (run) => run.billedUsd);
  const when = whenWidth(runs.map((run) => dates.relative(run.startedAt, now)));
  const figures = [
    {
      label: t('summary.successRate'),
      value: rate === undefined ? '—' : formatPercent(rate),
      // More is better here, so the ring never warns as it fills.
      mark:
        rate === undefined ? null : (
          <RingProgress value={rate} size={24} strokeWidth={3} warnAt={2} criticalAt={2} />
        ),
    },
    {
      label: t('summary.avgDuration'),
      value: time === undefined ? '—' : formatDuration(time),
      mark: <Timer aria-hidden strokeWidth={1.75} className="size-4 shrink-0 text-fg-muted" />,
    },
    {
      label: t('summary.avgCost'),
      value: cost === undefined ? '—' : formatCost(cost, i18n.language),
      mark: <Spend aria-hidden strokeWidth={1.75} className="size-4 shrink-0 text-fg-muted" />,
    },
  ];

  const startFresh = () =>
    runCommand('automations.update', {
      id: automation.id as `aut_${string}`,
      patch: { resetHandoff: true },
    }).then(
      () => toast({ title: t('toast.fresh'), tone: 'success' }),
      () => undefined,
    );

  return (
    <section aria-labelledby="automation-runs" className="flex min-h-0 flex-col gap-3">
      <div className="flex items-center gap-2">
        <h2 id="automation-runs" className="text-sm font-medium">
          {t('detail.runs')}
        </h2>
        <span className="text-xs text-fg-muted tabular">
          {status === 'ready' ? `${runs.length}${hasMore ? '+' : ''}` : null}
        </span>
        {runs.length > 0 ? <InfoTip>{t('summary.shown', { count: runs.length })}</InfoTip> : null}
        <span className="flex-1" />
        {runs.length > 0 ? (
          <Button
            size="sm"
            variant="ghost"
            icon={<RotateCcw strokeWidth={1.75} />}
            title={t('detail.freshHint')}
            onClick={() => void startFresh()}
          >
            {t('detail.fresh')}
          </Button>
        ) : null}
      </div>
      {error ? (
        <EmptyState
          size="sm"
          title={translateMessage(error.messageRef)}
          action={
            <Button size="sm" onClick={() => void query.refetch()}>
              {t('common:actions.retry')}
            </Button>
          }
        />
      ) : status !== 'ready' ? (
        <Skeleton className="h-40 w-full" />
      ) : (
        <>
          <dl className="grid grid-cols-3 gap-px overflow-hidden rounded-lg border border-line bg-line">
            {figures.map(({ label, value, mark }) => (
              <div key={label} className="flex min-w-0 flex-col gap-0.5 bg-surface px-3 py-2.5">
                <dt className="truncate text-2xs text-fg-muted">{label}</dt>
                <dd className="flex h-6 items-center justify-between gap-2 text-base font-medium tabular">
                  {value}
                  {mark}
                </dd>
              </div>
            ))}
          </dl>
          {runs.length === 0 ? (
            <EmptyState
              size="sm"
              icon={<History strokeWidth={1.75} className="size-5" />}
              title={t('detail.noRuns')}
              description={t('detail.noRunsHint')}
            />
          ) : (
            <div className="@container" style={{ '--run-when': when } as CSSProperties}>
              <RunHeadings />
              <ol className="flex flex-col">
                <AnimatePresence initial={false}>
                  {runs.map((run) => (
                    <motion.li
                      key={run.id}
                      variants={item}
                      initial="hidden"
                      animate="visible"
                      layout="position"
                    >
                      <RunItem
                        run={run}
                        expanded={open === run.id}
                        onToggle={() => setOpen((current) => (current === run.id ? null : run.id))}
                      />
                    </motion.li>
                  ))}
                </AnimatePresence>
              </ol>
            </div>
          )}
          {hasMore ? (
            <Button size="sm" variant="ghost" onClick={() => void query.fetchNext()}>
              {t('detail.moreRuns')}
            </Button>
          ) : null}
        </>
      )}
    </section>
  );
}
