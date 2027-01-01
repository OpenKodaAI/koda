import { useDeferredValue, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Button, Card, SearchInput, SegmentedControl } from '@/design-system/primitives';
import { usePagedQuery, type SessionUsageRow } from '@/services';
import { ReportsState } from '../components/ReportsState';
import { useReportsStore } from '../lib/reports-store';
import type { Names } from '../lib/use-names';
import { SessionDrawer } from './SessionDrawer';
import { SessionsTable } from './SessionsTable';

export interface SessionsTabProps {
  names: Names;
}

type StatusFilter = SessionUsageRow['status'] | 'all';
const STATUSES: StatusFilter[] = ['all', 'running', 'completed', 'failed', 'stopped'];

/** The sessions of the range, newest first and page by page; a row opens its steps. */
export function SessionsTab({ names }: SessionsTabProps) {
  const { t } = useTranslation('reports');
  const range = useReportsStore((s) => s.range);
  const filters = useReportsStore((s) => s.filters);
  const [query, setQuery] = useState('');
  const [status, setStatus] = useState<StatusFilter>('all');
  const [opened, setOpened] = useState<SessionUsageRow | undefined>();
  const [drawerOpen, setDrawerOpen] = useState(false);
  const words = useDeferredValue(query.trim());
  const sessions = usePagedQuery('reports.sessions', {
    range,
    ...filters,
    ...(status === 'all' ? {} : { status }),
    ...(words ? { query: words } : {}),
  });
  const { items } = sessions;

  return (
    <div className="flex flex-col gap-3">
      <div className="flex items-center gap-2">
        <SearchInput
          value={query}
          onValueChange={setQuery}
          maxLength={200}
          placeholder={t('sessions.search')}
          aria-label={t('sessions.search')}
          clearLabel={t('common:actions.clear')}
          className="max-w-xs"
          containerClassName="max-w-xs flex-1"
        />
        <SegmentedControl<StatusFilter>
          size="md"
          value={status}
          onValueChange={setStatus}
          options={STATUSES.map((value) => ({ value, label: t(`sessions.status.${value}`) }))}
          aria-label={t('sessions.statusLabel')}
        />
        {sessions.status === 'ready' ? (
          <span role="status" className="ml-auto text-xs text-fg-muted tabular">
            {t(sessions.hasMore ? 'sessions.countMore' : 'sessions.count', {
              count: items.length,
            })}
          </span>
        ) : null}
      </div>
      {sessions.status === 'ready' ? (
        <>
          <Card className="overflow-hidden">
            <SessionsTable
              rows={items}
              names={names}
              selectedId={drawerOpen ? opened?.id : undefined}
              onOpen={(row) => {
                setOpened(row);
                setDrawerOpen(true);
              }}
            />
          </Card>
          {sessions.hasMore ? (
            <Button
              size="sm"
              className="self-center"
              loading={sessions.refetching}
              onClick={() => void sessions.fetchNext()}
            >
              {t('common:actions.showMore')}
            </Button>
          ) : null}
        </>
      ) : (
        <ReportsState query={sessions} />
      )}
      <SessionDrawer
        open={drawerOpen}
        session={items.find((row) => row.id === opened?.id) ?? opened}
        names={names}
        onOpenChange={setDrawerOpen}
      />
    </div>
  );
}
