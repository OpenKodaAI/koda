import { useTranslation } from 'react-i18next';
import { useDates } from '@/shared/preferences';
import { Spinner } from '@/design-system/primitives';
import { useConnection, useDataLayer, useReconnectingBanner } from '@/services';
import { useNow } from '@/shared/live';

/**
 * "Reconnecting to Koda…" (L30 §5.5, §9): shown once the connection has been `reconnecting` for
 * 1 s, gone on `ready`. Floats over the window so the layout does not jump. A phone goes on showing
 * what it has, so there the banner also says how old that is (L30 §4.1).
 */
export function ReconnectingBanner() {
  const { t } = useTranslation();
  const visible = useReconnectingBanner();
  const { target } = useDataLayer();
  if (!visible) return null;
  return (
    <div className="pointer-events-none fixed inset-x-0 top-11 z-50 flex justify-center">
      <p
        role="status"
        className="flex items-center gap-2 rounded-md bg-raised px-3 py-1.5 text-xs text-fg shadow-float"
      >
        <Spinner size={12} className="text-warning" />
        {t('core_reconnecting')}
        {target === 'pwa' ? <LastSeen /> : null}
      </p>
    </div>
  );
}

function LastSeen() {
  const { t } = useTranslation();
  const dates = useDates();
  const { lastSeenAt } = useConnection();
  const now = useNow(60_000);
  if (lastSeenAt === null || lastSeenAt === undefined) return null;
  const iso = new Date(lastSeenAt).toISOString();
  return (
    <time dateTime={iso} className="text-fg-muted">
      {t('core_last_seen', { time: dates.moment(iso, now) })}
    </time>
  );
}
