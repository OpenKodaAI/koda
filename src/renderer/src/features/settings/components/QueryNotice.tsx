import { useTranslation } from 'react-i18next';
import { Button } from '@/design-system/primitives';

interface NoticeQuery {
  status: 'loading' | 'ready' | 'error' | 'unavailable';
  refetch: () => Promise<void>;
}
export function QueryNotice({ query }: { query: NoticeQuery }) {
  const { t } = useTranslation('settings');
  if (query.status === 'loading')
    return (
      <p role="status" className="text-sm text-fg-muted">
        {t('query.loading')}
      </p>
    );
  return (
    <div role="alert" className="flex flex-wrap items-center gap-2 text-sm text-fg-secondary">
      {t(query.status === 'error' ? 'query.error' : 'query.unavailable')}
      <Button size="sm" variant="secondary" onClick={() => void query.refetch()}>
        {t('query.retry')}
      </Button>
    </div>
  );
}
