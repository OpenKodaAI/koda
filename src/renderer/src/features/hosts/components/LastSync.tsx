import { useTranslation } from 'react-i18next';
import { Timestamp } from '@/design-system/primitives';
import { useHere } from '../hooks/use-hosts';

/** When this computer last read what the host did. `lost`: it never reads the rest (L24b §5.23). */
export function LastSync({ at, lost = false }: { at: string | null; lost?: boolean }) {
  const { t } = useTranslation('hosts');
  const here = useHere();
  if (at === null && !lost) return null;
  return (
    <div className="flex flex-col gap-1 text-xs text-fg-secondary">
      <p>
        {at === null ? (
          t('sync.never', here)
        ) : (
          <>
            {t('sync.last')} <Timestamp date={at} />
          </>
        )}
      </p>
      {lost ? <p>{t('sync.lost')}</p> : null}
    </div>
  );
}
