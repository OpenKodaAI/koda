import { useTranslation } from 'react-i18next';
import { formatDuration } from '@/shared/lib/format';
import { useNow } from '@/shared/live';
import { pendingAnnouncement } from '../model';

/**
 * What a screen reader hears (polite, never every tick): that the answer is held and can be undone,
 * and the expiry at its thresholds.
 */
export function PendingAnnouncer({ expiresAt, held }: { expiresAt: string | null; held: boolean }) {
  const { t } = useTranslation('chat');
  const now = useNow(expiresAt ? 5_000 : 60_000);
  const secondsLeft = expiresAt ? Math.round((Date.parse(expiresAt) - now) / 1_000) : null;
  const line = pendingAnnouncement({ held, secondsLeft });
  return (
    <p aria-live="polite" aria-atomic className="sr-only">
      {line ? t(`pending.announce.${line}`) : ''}
    </p>
  );
}

/** "· Expires in 23h" for an approval that expires (L09 §5.8 item 6). */
export function Expiry({ expiresAt }: { expiresAt: string | null }) {
  const slow = useNow(30_000);
  if (!expiresAt) return null;
  // Close to the end the count moves by the second; far from it, by the half minute.
  return Date.parse(expiresAt) - slow < 5 * 60_000 ? (
    <Countdown expiresAt={expiresAt} interval={1_000} />
  ) : (
    <Countdown expiresAt={expiresAt} interval={30_000} />
  );
}

function Countdown({ expiresAt, interval }: { expiresAt: string; interval: number }) {
  const { t } = useTranslation('chat');
  const now = useNow(interval);
  const left = Math.max(0, Math.round((Date.parse(expiresAt) - now) / 1_000));
  return (
    <span className="tabular">
      {' · '}
      {left === 0 ? t('pending.expired') : t('pending.expires', { time: formatDuration(left) })}
    </span>
  );
}
