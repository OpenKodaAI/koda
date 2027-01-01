import { useTranslation } from 'react-i18next';
import { ModelIcon } from '@/design-system/brands';
import { AgentAvatar } from '@/design-system/mascots';
import { DataTable, Timestamp, type DataTableColumn } from '@/design-system/primitives';
import type { SessionUsageRow } from '@/services';
import { formatDuration } from '@/shared/lib/format';
import { sortable } from '../lib/report-utils';
import { useFormatters } from '../lib/use-formatters';
import type { Names } from '../lib/use-names';
import { SessionStatusBadge } from './SessionStatusBadge';

export interface SessionsTableProps {
  rows: SessionUsageRow[];
  names: Names;
  selectedId?: string;
  onOpen: (row: SessionUsageRow) => void;
}

export function SessionsTable({ rows, names, selectedId, onOpen }: SessionsTableProps) {
  const { t } = useTranslation('reports');
  const f = useFormatters();

  const columns: DataTableColumn<SessionUsageRow>[] = [
    {
      id: 'title',
      header: t('sessions.columns.title'),
      // Takes the leftover width; `w-0 min-w-full` keeps long titles from widening the table.
      width: '100%',
      sortValue: (s) => s.title,
      cell: (s) => (
        <span className="flex w-0 min-w-full flex-col py-1 leading-tight">
          <span className="truncate" title={s.title}>
            {s.title}
          </span>
          <span className="flex min-w-0 items-center gap-1 text-xs text-fg-muted">
            {s.modelId ? (
              <ModelIcon
                model={s.modelId.slice(s.modelId.indexOf(':') + 1)}
                size={14}
                label={null}
                color
                className="shrink-0"
              />
            ) : null}
            <span className="truncate">{names.modelName(s.modelId)}</span>
          </span>
        </span>
      ),
    },
    {
      id: 'agent',
      header: t('sessions.columns.agent'),
      sortValue: (s) => names.agentName(s.agentId),
      cell: (s) => {
        const agent = names.agent(s.agentId);
        return (
          <span className="flex items-center gap-2">
            {agent ? (
              <AgentAvatar
                agent={agent}
                size="sm"
                showStatus={false}
                animated={false}
                label={null}
              />
            ) : null}
            <span className="text-fg-secondary">{names.agentName(s.agentId)}</span>
          </span>
        );
      },
    },
    {
      id: 'started',
      header: t('sessions.columns.started'),
      align: 'right',
      sortValue: (s) => s.startedAt,
      cell: (s) => <Timestamp date={s.startedAt} className="text-xs text-fg-muted" />,
    },
    {
      id: 'duration',
      header: t('sessions.columns.duration'),
      numeric: true,
      sortValue: (s) => s.durationSeconds,
      cell: (s) => formatDuration(s.durationSeconds),
    },
    {
      id: 'tokens',
      header: t('sessions.columns.tokens'),
      numeric: true,
      sortValue: (s) => s.tokens,
      cell: (s) => f.tokens(s.tokens),
    },
    {
      id: 'cost',
      header: t('table.billed'),
      numeric: true,
      sortValue: (s) => sortable(s.billedUsd),
      cell: (s) => f.cost(s.billedUsd),
    },
    ...(rows.some((row) => row.equivalentUsd !== 0)
      ? [
          {
            id: 'equivalent',
            header: t('table.equivalent'),
            numeric: true,
            sortValue: (s: SessionUsageRow) => sortable(s.equivalentUsd),
            cell: (s: SessionUsageRow) =>
              s.equivalentUsd === 0 ? null : f.about(f.cost(s.equivalentUsd)),
            className: 'text-fg-secondary',
          },
        ]
      : []),
    {
      id: 'status',
      header: t('sessions.columns.status'),
      sortValue: (s) => s.status,
      cell: (s) => <SessionStatusBadge status={s.status} />,
    },
  ];

  return (
    <DataTable
      columns={columns}
      rows={rows}
      getRowId={(s) => s.id}
      selectedId={selectedId}
      onRowClick={onOpen}
      defaultSort={{ id: 'started', direction: 'desc' }}
      empty={t('sessions.empty')}
    />
  );
}
