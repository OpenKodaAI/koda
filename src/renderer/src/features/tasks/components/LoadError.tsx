import { useTranslation } from 'react-i18next';
import { Button, EmptyState } from '@/design-system/primitives';
import type { useTaskCounts } from '@/services';
import { translateMessage } from '@/shared/i18n/translate-message';

export interface LoadErrorProps {
  error: ReturnType<typeof useTaskCounts>['error'];
  onRetry: () => void;
}

/** The Core could not answer: its reason, and another try. */
export function LoadError({ error, onRetry }: LoadErrorProps) {
  const { t } = useTranslation('tasks');
  return (
    <EmptyState
      className="h-full"
      title={t('loadFailed')}
      description={error ? translateMessage(error.messageRef) : undefined}
      action={
        <Button variant="secondary" onClick={onRetry}>
          {t('common:actions.retry')}
        </Button>
      }
    />
  );
}
