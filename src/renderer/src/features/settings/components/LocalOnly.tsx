import type { ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import { useDataLayer } from '@/services';

/** Settings that only the computer of the Core may change: a paired device sees them, no more. */
export function LocalOnly({ children }: { children: ReactNode }) {
  const { t } = useTranslation('settings');
  if (useDataLayer().target !== 'pwa') return children;
  return (
    <>
      <p role="note" className="text-sm text-fg-secondary">
        {t('localOnly')}
      </p>
      <fieldset disabled className="contents">
        {children}
      </fieldset>
    </>
  );
}
