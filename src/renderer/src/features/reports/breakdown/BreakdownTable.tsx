import { useTranslation } from 'react-i18next';
import { ModelIcon } from '@/design-system/brands';
import { AgentAvatar } from '@/design-system/mascots';
import { Card, DataTable, type DataTableColumn } from '@/design-system/primitives';
import type { UsageBreakdownRow } from '@/services';
import { cn } from '@/shared/lib/cn';
import { shareOf, sortable, trendOf } from '../lib/report-utils';
import { useReportsStore } from '../lib/reports-store';
import { useFormatters } from '../lib/use-formatters';
import type { Names } from '../lib/use-names';
import { ShareBar } from '../components/ShareBar';
import { TrendText } from '../components/TrendText';

export interface BreakdownTableProps {
  kind: 'models' | 'agents';
  rows: UsageBreakdownRow[];
  names: Names;
  selectedId?: string;
  onSelect: (id: string) => void;
}

/** Sortable per-model or per-agent numbers; selecting a row drives the detail chart. */
export function BreakdownTable({ kind, rows, names, selectedId, onSelect }: BreakdownTableProps) {
  const { t } = useTranslation('reports');
  const f = useFormatters();
  const metric = useReportsStore((s) => s.metric);
  const label = kind === 'models' ? names.modelRow : names.agentRow;
  // Without subscription work the column would be a list of zeros.
  const equivalent = rows.some((row) => row.equivalentUsd !== 0);

  const columns: DataTableColumn<UsageBreakdownRow>[] = [
    {
      id: 'name',
      header: kind === 'models' ? t('table.model') : t('table.agent'),
      sortValue: label,
      cell: (row) => {
        const agent = kind === 'agents' ? names.agent(row.id) : undefined;
        return (
          <span className="flex min-w-0 items-center gap-2.5 py-1">
            {agent ? (
              <AgentAvatar
                agent={agent}
                size="sm"
                showStatus={false}
                animated={false}
                label={null}
              />
            ) : kind === 'agents' ? null : (
              <ModelIcon
                model={row.sublabel ?? row.id}
                provider={names.brandOf(row.id)}
                size={16}
                label={null}
                color
                className="shrink-0"
              />
            )}
            <span className="flex min-w-0 flex-col leading-tight">
              <span className="truncate text-sm text-fg">{label(row)}</span>
              <span
                className={cn('truncate text-xs text-fg-muted', kind === 'models' && 'font-mono')}
              >
                {row.sublabel}
              </span>
            </span>
          </span>
        );
      },
    },
    {
      id: 'requests',
      header: t('table.requests'),
      numeric: true,
      sortValue: (r) => r.requests,
      cell: (r) => f.count(r.requests),
    },
    {
      id: 'input',
      header: t('table.input'),
      numeric: true,
      sortValue: (r) => r.inputTokens,
      cell: (r) => f.tokens(r.inputTokens),
      className: 'text-fg-secondary',
    },
    {
      id: 'output',
      header: t('table.output'),
      numeric: true,
      sortValue: (r) => r.outputTokens,
      cell: (r) => f.tokens(r.outputTokens),
      className: 'text-fg-secondary',
    },
    {
      id: 'cached',
      header: t('table.cached'),
      numeric: true,
      sortValue: (r) => r.cachedTokens,
      cell: (r) => f.tokens(r.cachedTokens),
      className: 'text-fg-secondary',
    },
    {
      id: 'cost',
      header: t('table.billed'),
      numeric: true,
      sortValue: (r) => sortable(r.billedUsd),
      cell: (r) => f.money(r.billedUsd, r),
    },
    ...(equivalent
      ? [
          {
            id: 'equivalent',
            header: t('table.equivalent'),
            numeric: true,
            sortValue: (r: UsageBreakdownRow) => sortable(r.equivalentUsd),
            cell: (r: UsageBreakdownRow) =>
              r.equivalentUsd === 0 ? null : f.about(f.money(r.equivalentUsd, r)),
            className: 'text-fg-secondary',
          },
        ]
      : []),
    {
      id: 'share',
      header: t('table.share'),
      width: 140,
      sortValue: (r) => shareOf(r, metric),
      cell: (r) => (
        <span className="flex w-full items-center gap-2">
          <ShareBar value={shareOf(r, metric)} className="h-1" />
          <span className="w-8 shrink-0 text-right text-xs text-fg-muted tabular">
            {f.percent(shareOf(r, metric))}
          </span>
        </span>
      ),
    },
    {
      id: 'trend',
      header: t('table.trend'),
      align: 'right',
      sortValue: (r) => trendOf(r, metric) ?? -2,
      cell: (r) => <TrendText value={trendOf(r, metric)} invert />,
    },
  ];

  return (
    <Card className="overflow-hidden">
      <DataTable
        columns={columns}
        rows={rows}
        getRowId={(row) => row.id}
        selectedId={selectedId}
        onRowClick={(row) => onSelect(row.id)}
        defaultSort={{ id: 'cost', direction: 'desc' }}
      />
    </Card>
  );
}
