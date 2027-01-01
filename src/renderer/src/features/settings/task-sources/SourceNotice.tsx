import { useTranslation } from 'react-i18next';
import { Button } from '@/design-system/primitives';
import { errorCode, type useQuery } from '@/services';
import { KeyHint } from './KeyHint';
import type { SourceLink } from './source-draft';
import { translateMessage } from '@/shared/i18n/translate-message';

export interface SourceNoticeProps {
  error: ReturnType<typeof useQuery>['error'];
  /** What the failure means here, before its reason. */
  text?: string;
  /** The account that was read, for the hint that it needs a key. */
  account?: { source: SourceLink['source']; accountId: string };
  onRetry?: () => void;
}

/** A read of the tracker that failed: its reason, and another try. */
export function SourceNotice({ error, text, account, onRetry }: SourceNoticeProps) {
  const { t } = useTranslation('settings');
  if (account && errorCode(error) === 'integrations.api_credential_required')
    return <KeyHint {...account} required />;
  return (
    <div role="alert" className="flex flex-wrap items-center gap-2 text-sm text-fg-secondary">
      <span>
        {text} {error ? translateMessage(error.messageRef) : null}
      </span>
      {onRetry ? (
        <Button size="sm" onClick={onRetry}>
          {t('common:actions.retry')}
        </Button>
      ) : null}
    </div>
  );
}
