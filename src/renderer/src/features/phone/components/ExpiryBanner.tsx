import { Clock } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { daysLeft, usePhone } from '@/services';
import { useNow } from '@/shared/live';

/** The last three days of this phone's access (L24 §9). */
export function ExpiryBanner() {
  const { t } = useTranslation();
  const { own } = usePhone();
  const now = useNow(60_000);
  const days = own ? daysLeft(own, now) : undefined;
  if (days === undefined) return null;
  return (
    <p
      role="status"
      className="flex shrink-0 items-center gap-2 bg-warning-soft px-3 py-2 text-xs text-fg"
    >
      <Clock strokeWidth={1.75} className="size-3.5 shrink-0 text-warning" aria-hidden />
      {days <= 1 ? t('pwa.expiry_today') : t('pwa.expiry', { count: days })}
    </p>
  );
}
