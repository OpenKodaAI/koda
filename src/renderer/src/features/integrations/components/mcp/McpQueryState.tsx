import { useTranslation } from 'react-i18next';
import { Button } from '@/design-system/primitives';
import type { QueryResult } from '@/services';
import { translateMessage } from '@/shared/i18n/translate-message';

type State = Pick<QueryResult<unknown>, 'status' | 'refetch' | 'error'>;
export function McpQueryState({ query }: { query: State }) {
  const { t } = useTranslation('integrations');
  if (query.status === 'unavailable') return <p>{t('common:coming_soon')}</p>;
  if (query.status === 'loading') return <p role="status">{t('loading')}</p>;
  return (
    <div role="alert" className="flex items-center gap-3 text-danger">
      {query.error ? translateMessage(query.error.messageRef) : t('mcpManage.failed')}
      <Button size="sm" onClick={() => void query.refetch()}>
        {t('common:actions.retry')}
      </Button>
    </div>
  );
}
