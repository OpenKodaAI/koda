import { useTranslation } from 'react-i18next';
import { useDates } from '@/shared/preferences';
import { Link } from 'react-router';
import { AgentAvatar } from '@/design-system/mascots';
import type { AgentView, CoreAutomation } from '@/services';
import { cn } from '@/shared/lib/cn';
import { useNow } from '@/shared/live';
import { formatNextRun } from '../lib/stats';
import { AutomationMenu } from './AutomationMenu';
import { AutomationSwitch } from './AutomationSwitch';
import { HostOwedNote } from './host/HostOwedNote';
import { RunSparkline } from './RunSparkline';
import { RunStatusGlyph } from './RunStatusGlyph';
import { useTriggerLabel } from './use-trigger-label';

export interface AutomationRowProps {
  automation: CoreAutomation;
  agent: AgentView | undefined;
}

/**
 * Row of 64px straight on the page: the agent who runs it (its mood shows on the avatar), name and
 * trigger, last run, next run, recent history, switch and `⋯`.
 */
export function AutomationRow({ automation, agent }: AutomationRowProps) {
  const { t } = useTranslation('automations');
  const dates = useDates();
  const triggerLabel = useTriggerLabel();
  const now = useNow();
  const last = automation.runs[0];
  const paused = !automation.enabled;

  const next = paused
    ? t(
        automation.pausedReason && automation.pausedReason !== 'user'
          ? `paused.${automation.pausedReason}.short`
          : 'nextRun.paused',
      )
    : automation.trigger.kind !== 'schedule'
      ? t('nextRun.onEvent')
      : automation.nextRunAt
        ? formatNextRun(automation.nextRunAt, t, now)
        : t('nextRun.none');

  return (
    <div
      className={cn(
        'group relative flex min-h-16 items-center gap-3 rounded-2xl px-3 py-1 @lg:gap-4',
        'transition-colors duration-(--duration-fast) hover:bg-hover',
      )}
    >
      {/* Paused: the mascot and sparkline fade; text turns muted but is never dimmed with opacity. */}
      <div className="flex min-w-0 flex-1 items-center gap-3 @lg:gap-4">
        {agent ? (
          <AgentAvatar
            agent={agent}
            size="md"
            dimmed={paused}
            ringClassName="ring-canvas"
            label={agent.name}
          />
        ) : null}
        <div className="flex min-w-0 flex-1 flex-col">
          <Link
            to={`/automations/${automation.id}`}
            className={cn(
              'truncate text-base outline-none after:absolute after:inset-0 after:rounded-2xl focus-visible:after:outline-2 focus-visible:after:outline-ring',
              paused ? 'text-fg-secondary' : 'text-fg',
            )}
          >
            {automation.name}
          </Link>
          <p className="truncate text-sm text-fg-muted">
            {[triggerLabel(automation), agent?.name].filter(Boolean).join(' · ')}
            {/* Without the width for a column of its own. */}
            <span className="@md:hidden"> · {next}</span>
          </p>
          <HostOwedNote install={automation.hostInstall} className="truncate" />
        </div>
        <span className="hidden w-16 shrink-0 items-center gap-1.5 text-sm text-fg-muted tabular @lg:flex">
          {last ? (
            <>
              <RunStatusGlyph status={last.status} size={12} />
              {dates.relative(last.startedAt, now)}
            </>
          ) : (
            t('run.never')
          )}
        </span>
        <span
          className={cn(
            'hidden w-24 shrink-0 truncate text-sm tabular @md:block',
            paused ? 'text-fg-muted' : 'text-fg-secondary',
          )}
          title={paused ? next : undefined}
        >
          <span className="sr-only">{t('row.nextRun')}: </span>
          {next}
        </span>
        <RunSparkline
          runs={automation.runs}
          className={cn('hidden shrink-0 @xl:flex', paused && 'opacity-50')}
        />
      </div>
      <div className="relative z-10 flex shrink-0 items-center gap-1.5">
        <AutomationSwitch automation={automation} />
        <AutomationMenu automation={automation} />
      </div>
    </div>
  );
}
