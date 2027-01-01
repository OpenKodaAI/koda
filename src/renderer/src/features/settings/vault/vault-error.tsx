import { useTranslation } from 'react-i18next';
import { errorCode, errorParams, type useCommand } from '@/services';
import { translateMessage } from '@/shared/i18n/translate-message';

/** Why the vault refused. After five wrong passphrases it says how long the next try has to wait. */
export function VaultError({ error }: { error: ReturnType<typeof useCommand>['error'] }) {
  const { t } = useTranslation('settings');
  if (!error) return null;
  const wait = errorCode(error) === 'rpc.rate_limited' ? errorParams(error)?.['retryAfterMs'] : 0;
  const seconds = typeof wait === 'number' ? Math.ceil(wait / 1_000) : 0;
  return (
    <p role="alert" className="text-xs text-danger">
      {seconds <= 0
        ? translateMessage(error.messageRef)
        : seconds < 120
          ? t('vault.waitSeconds', { count: seconds })
          : t('vault.waitMinutes', { count: Math.ceil(seconds / 60) })}
    </p>
  );
}
