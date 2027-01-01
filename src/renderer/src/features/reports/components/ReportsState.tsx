import { useTranslation } from 'react-i18next';
import { Button, ComingSoon, EmptyState } from '@/design-system/primitives';
import type { QueryResult } from '@/services';
import { translateMessage } from '@/shared/i18n/translate-message';
import { ReportsSkeleton } from './ReportsSkeleton';

export interface ReportsStateProps {
  query: Pick<QueryResult<unknown>, 'status' | 'error' | 'refetch'>;
}

/** What a tab shows before it has an answer: loading, not served yet, or the error with Retry. */
export function ReportsState({ query }: ReportsStateProps) {
  const { t } = useTranslation('reports');
  if (query.status === 'unavailable') return <ComingSoon fill />;
  if (query.status !== 'error') return <ReportsSkeleton />;
  return (
    <div role="alert">
      <EmptyState
        className="py-24"
        title={t('failed.title')}
        description={query.error ? translateMessage(query.error.messageRef) : undefined}
        action={
          <Button variant="primary" onClick={() => void query.refetch()}>
            {t('common:actions.retry')}
          </Button>
        }
      />
    </div>
  );
}
