import { useTranslation } from 'react-i18next';
import { Button, ComingSoon, Skeleton } from '@/design-system/primitives';
import { translateMessage } from '@/shared/i18n/translate-message';
import type { QueryResult, PagedQueryResult } from '@/services';

type State = Pick<QueryResult<unknown>, 'status' | 'refetch' | 'error'>;
export function CodeQueryState({ query }: { query: State }) {
  const { t } = useTranslation('code');
  if (query.status === 'unavailable') return <ComingSoon />;
  if (query.status === 'loading') return <Skeleton className="m-3 h-8 w-40" />;
  if (query.status === 'error' || query.error)
    return (
      <div
        className="flex items-center justify-center gap-2 p-3 text-sm text-fg-muted"
        role="alert"
      >
        {query.error ? translateMessage(query.error.messageRef) : t('load.failed')}
        <Button size="sm" onClick={() => void query.refetch()}>
          {t('common:actions.retry')}
        </Button>
      </div>
    );
  return null;
}

export function MoreRows({ query }: { query: PagedQueryResult<unknown> }) {
  const { t } = useTranslation('code');
  if (query.status !== 'ready' || query.error) return <CodeQueryState query={query} />;
  if (!query.hasMore) return null;
  return (
    <div className="flex justify-center p-2">
      <Button size="sm" loading={query.refetching} onClick={() => void query.fetchNext()}>
        {t('common:actions.showMore')}
      </Button>
    </div>
  );
}
