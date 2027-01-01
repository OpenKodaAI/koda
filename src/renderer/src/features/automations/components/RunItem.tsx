import { ChevronRight, Square } from 'lucide-react';
import { AnimatePresence, motion } from 'motion/react';
import { useTranslation } from 'react-i18next';
import { collapse, useVariants } from '@/design-system/motion';
import { IconButton } from '@/design-system/primitives';
import type { CoreAutomationRun } from '@/services';
import { cn } from '@/shared/lib/cn';
import { formatDuration, formatMoney, formatTokens } from '@/shared/lib/format';
import { useDates } from '@/shared/preferences';
import { useNow } from '@/shared/live';
import { useAutomationCommands } from '../data/use-automation-commands';
import { isActive } from '../lib/stats';
import { LiveTimer } from './LiveTimer';
import { runColumns } from './run-columns';
import { RunDetails } from './RunDetails';
import { RunStatusGlyph } from './RunStatusGlyph';
import { useRunSummary } from './use-run-summary';

export interface RunItemProps {
  run: CoreAutomationRun;
  expanded: boolean;
  onToggle: () => void;
}

/** One run: status, started, duration, tokens, cost, summary; expands to its details. */
export function RunItem({ run, expanded, onToggle }: RunItemProps) {
  const { t, i18n } = useTranslation('automations');
  const dates = useDates();
  const variants = useVariants(collapse);
  const now = useNow();
  const summary = useRunSummary();
  const { cancelRun } = useAutomationCommands();
  const active = isActive(run);
  const running = run.status === 'running';

  return (
    <div className={cn('relative rounded-md', expanded && 'bg-hover')}>
      {active ? (
        <IconButton
          label={t('run.cancel')}
          size="sm"
          onClick={() => void cancelRun(run.id)}
          className="absolute top-1 right-1 z-10"
        >
          <Square strokeWidth={1.75} />
        </IconButton>
      ) : null}
      <button
        type="button"
        aria-expanded={expanded}
        onClick={onToggle}
        className={cn(
          runColumns,
          'h-9 w-full rounded-md text-left text-xs outline-none hover:bg-hover focus-visible:outline-2 focus-visible:outline-ring',
        )}
      >
        <RunStatusGlyph status={run.status} size={13} />
        <span className="whitespace-nowrap text-fg-secondary tabular">
          {dates.relative(run.startedAt, now)}
        </span>
        <span className="text-fg-muted tabular">
          {running ? (
            <LiveTimer since={run.startedAt} className="text-warning" />
          ) : run.durationSeconds === null ? (
            '—'
          ) : (
            formatDuration(run.durationSeconds)
          )}
        </span>
        <span className="hidden text-fg-muted tabular @md:block">
          {active || run.tokens === null ? '—' : formatTokens(run.tokens, i18n.language)}
        </span>
        <span className="text-fg-muted tabular">
          {active ? '—' : formatMoney(run.billedUsd, {}, i18n.language)}
        </span>
        <span className={cn('truncate', run.status === 'success' ? 'text-fg' : 'text-fg-muted')}>
          {summary(run)}
        </span>
        {active ? (
          <span />
        ) : (
          <ChevronRight
            strokeWidth={1.75}
            aria-hidden
            className={cn(
              'size-3.5 text-fg-faint transition-transform duration-(--duration-base)',
              expanded && 'rotate-90',
            )}
          />
        )}
      </button>
      <AnimatePresence initial={false}>
        {expanded ? (
          <motion.div
            key="output"
            variants={variants}
            initial="hidden"
            animate="visible"
            exit="exit"
            className="overflow-hidden"
          >
            <RunDetails run={run} />
          </motion.div>
        ) : null}
      </AnimatePresence>
    </div>
  );
}
