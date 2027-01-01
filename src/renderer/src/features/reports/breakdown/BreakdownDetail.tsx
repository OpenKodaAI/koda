import { useTranslation } from 'react-i18next';
import { useDates } from '@/shared/preferences';
import { AreaChart } from '@/design-system/charts';
import { AgentAvatar, mascotHueColor } from '@/design-system/mascots';
import { Card, CardBody, Skeleton } from '@/design-system/primitives';
import { chartSeries } from '@/design-system/tokens';
import { useQuery, type UsageBreakdownRow } from '@/services';
import { cn } from '@/shared/lib/cn';
import { MetricControl } from '../components/MetricControl';
import { ReportsState } from '../components/ReportsState';
import { UsageNotes } from '../components/UsageNotes';
import { metricValue, pointLabel, shareOf, type ReportRange } from '../lib/report-utils';
import { useReportsStore } from '../lib/reports-store';
import { useFormatters } from '../lib/use-formatters';
import type { Names } from '../lib/use-names';

export interface BreakdownDetailProps {
  kind: 'models' | 'agents';
  range: ReportRange;
  row: UsageBreakdownRow;
  names: Names;
}

const HEIGHT = 200;

/** The selected model or agent over the range, as the Core counted it, with its numbers. */
export function BreakdownDetail({ kind, range, row, names }: BreakdownDetailProps) {
  const { t } = useTranslation('reports');
  const dates = useDates();
  const f = useFormatters();
  const metric = useReportsStore((s) => s.metric);
  const filters = useReportsStore((s) => s.filters);
  const dimension = kind === 'models' ? 'model' : 'agent';
  const query = useQuery('reports.series', { range, ...filters, dimension, id: row.id });
  const agent = kind === 'agents' ? names.agent(row.id) : undefined;
  const label = kind === 'agents' ? names.agentRow(row) : names.modelRow(row);
  const color = agent ? mascotHueColor(agent.mascot.hue, { l: 0.72, c: 0.13 }) : chartSeries[0];
  const money = metric === 'billed' || metric === 'equivalent';

  const figures = [
    [t('table.billed'), f.money(row.billedUsd, row)],
    ...(row.equivalentUsd === 0
      ? []
      : [[t('table.equivalent'), f.about(f.money(row.equivalentUsd, row))]]),
    [t('table.tokens'), f.tokens(row.tokens)],
    [t('table.requests'), f.count(row.requests)],
    [t('table.share'), f.percent(shareOf(row, metric))],
  ];

  return (
    <Card>
      <CardBody className="flex flex-col gap-4">
        <div className="flex flex-wrap items-center gap-x-8 gap-y-3">
          <div className="flex min-w-0 items-center gap-2.5">
            {agent ? <AgentAvatar agent={agent} size="md" showStatus={false} label={null} /> : null}
            <div className="min-w-0">
              <div className="truncate text-base font-medium text-fg">{label}</div>
              <div
                className={cn('truncate text-xs text-fg-muted', kind === 'models' && 'font-mono')}
              >
                {row.sublabel}
              </div>
            </div>
          </div>
          <dl className="flex flex-1 flex-wrap gap-x-8 gap-y-2">
            {figures.map(([name, value]) => (
              <div key={name} className="flex flex-col">
                <dt className="text-xs text-fg-muted">{name}</dt>
                <dd className="text-lg font-semibold text-fg tabular">{value}</dd>
              </div>
            ))}
          </dl>
          <MetricControl />
        </div>
        <UsageNotes usage={row} />
        {query.data ? (
          <AreaChart
            key={`${row.id}-${range}-${metric}`}
            series={[{ name: label, values: query.data.map((p) => metricValue(p, metric)), color }]}
            labels={query.data.map((p) => pointLabel(p.date, range, dates))}
            height={HEIGHT}
            stacked
            formatValue={f.metric(metric)}
            formatTick={money ? f.costTick : undefined}
            label={t('detail.chartLabel', { name: label })}
          />
        ) : query.status === 'loading' ? (
          <Skeleton className="w-full" style={{ height: HEIGHT }} />
        ) : (
          <ReportsState query={query} />
        )}
      </CardBody>
    </Card>
  );
}
