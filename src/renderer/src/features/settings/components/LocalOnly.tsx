import type { ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import { useDataLayer } from '@/services';

/**
 * Settings that only the computer of the Core may change: a paired device sees them, no more. `said` is
 * for a section whose page has said it already.
 */
export function LocalOnly({ children, said = false }: { children: ReactNode; said?: boolean }) {
  const { t } = useTranslation('settings');
  if (useDataLayer().target !== 'pwa') return children;
  return (
    <>
      {said ? null : (
        <p role="note" className="text-sm text-fg-secondary">
          {t('localOnly')}
        </p>
      )}
      <fieldset disabled className="contents">
        {children}
      </fieldset>
    </>
  );
}
