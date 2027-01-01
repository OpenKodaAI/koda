import { useTranslation } from 'react-i18next';
import { Button, Skeleton } from '@/design-system/primitives';

export interface ListStateProps {
  query: { status: string; data?: unknown; refetch: () => Promise<void> };
  /** Said when the list came back with nothing in it. */
  empty: string | undefined;
}

/** What a popover shows in place of its rows: loading, a failed read with Retry, or nothing. */
export function ListState({ query, empty }: ListStateProps) {
  const { t } = useTranslation('statusbar');
  if (query.data !== undefined)
    return empty ? <p className="text-xs text-fg-muted">{empty}</p> : null;
  if (query.status === 'loading') return <Skeleton lines={2} />;
  return (
    <div role="alert" className="flex items-center gap-2 text-xs text-fg-muted">
      <span className="min-w-0 flex-1">{t('list.failed')}</span>
      <Button size="sm" variant="ghost" onClick={() => void query.refetch().catch(() => undefined)}>
        {t('common:actions.retry')}
      </Button>
    </div>
  );
}
