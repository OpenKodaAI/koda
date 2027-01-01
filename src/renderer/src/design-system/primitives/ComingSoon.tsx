import { useTranslation } from 'react-i18next';
import { Button } from './Button';
import { EmptyState } from './EmptyState';

export interface ComingSoonProps {
  /** Fills the space of a page body instead of sitting in a panel. */
  fill?: boolean;
  /** Error-code message key (`errors` namespace) when the query failed instead. */
  errorKey?: string;
  onRetry?: () => void;
}

/**
 * The shared empty state of a procedure the Core does not serve yet (L30 §5.3, key
 * `common.coming_soon`), or of a query that failed four times, with Retry (§5.4 rule 8).
 */
export function ComingSoon({ errorKey, onRetry, fill }: ComingSoonProps) {
  const { t } = useTranslation();
  return (
    <EmptyState
      size={fill ? 'md' : 'sm'}
      className={fill ? 'h-full' : undefined}
      title={errorKey ? t(errorKey, { ns: 'errors' }) : t('coming_soon')}
      action={
        errorKey && onRetry ? (
          <Button size="sm" variant="secondary" onClick={onRetry}>
            {t('actions.retry')}
          </Button>
        ) : undefined
      }
    />
  );
}
