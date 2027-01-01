import { useTranslation } from 'react-i18next';
import { useNavigate } from 'react-router';
import { KeyValue, ListRow, SectionHeader } from '@/design-system/primitives';
import type { CoreAutomation } from '@/services';
import { formatMoney, formatTokens } from '@/shared/lib/format';
import { useDates } from '@/shared/preferences';
import { useNow } from '@/shared/live';
import { lastWeek, runTotal } from '../lib/stats';
import { RunStatusGlyph } from './RunStatusGlyph';
import { useRunSummary } from './use-run-summary';

export interface AutomationsSidePanelProps {
  automations: CoreAutomation[];
  /** The runs of the only automation shown, when the page has read more than the row carries. */
  runs?: { items: CoreAutomation['runs']; more: boolean };
}

/** The Core puts this many runs in each row (L18 §3.1). */
const RUNS_IN_ROW = 10;

/** Right panel: this week's spend and the latest failures to look at. */
export function AutomationsSidePanel({ automations, runs }: AutomationsSidePanelProps) {
  const { t, i18n } = useTranslation('automations');
  const dates = useDates();
  const navigate = useNavigate();
  const summary = useRunSummary();
  const now = useNow();
  const weeks = runs
    ? [lastWeek(runs.items, runs.more, now)]
    : automations.map((row) => lastWeek(row.runs, row.runs.length >= RUNS_IN_ROW, now));
  const week = weeks.flatMap((one) => one.runs);
  const complete = weeks.every((one) => one.complete);
  const tokens = runTotal(week, (run) => run.tokens);
  const cost = runTotal(week, (run) => run.billedUsd);
  const names = new Map(automations.map(({ id, name }) => [id, name]));
  const failures = week
    .filter((run) => run.status === 'failed')
    .sort((a, b) => b.startedAt.localeCompare(a.startedAt))
    .slice(0, 5);
  const least = complete ? '' : '≥ ';

  return (
    <div className="flex flex-col gap-4 p-3">
      <section>
        <SectionHeader title={t('panel.thisWeek')} />
        <KeyValue
          className="px-2"
          items={[
            { label: t('stats.runsWeek'), value: `${least}${week.length}` },
            {
              label: t('panel.tokens'),
              value:
                tokens.value === null
                  ? '—'
                  : `${tokens.partial ? '≥ ' : least}${formatTokens(tokens.value, i18n.language)}`,
            },
            {
              label: t('panel.cost'),
              value: formatMoney(cost.value, { partial: cost.partial || !complete }, i18n.language),
            },
          ]}
        />
      </section>
      <section>
        <SectionHeader title={t('panel.failures')} count={failures.length} />
        {failures.length === 0 ? (
          <p className="px-2 text-xs text-fg-muted">{t('panel.noFailures')}</p>
        ) : (
          failures.map((run) => (
            <ListRow
              key={run.id}
              size="lg"
              leading={<RunStatusGlyph status="failed" />}
              title={runs ? summary(run) : (names.get(run.automationId) ?? '')}
              subtitle={runs ? undefined : summary(run)}
              meta={dates.relative(run.startedAt, now)}
              onClick={runs ? undefined : () => navigate(`/automations/${run.automationId}`)}
            />
          ))
        )}
      </section>
    </div>
  );
}
