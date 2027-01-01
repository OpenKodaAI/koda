import { useTranslation } from 'react-i18next';
import { useDates } from '@/shared/preferences';
import type { DaySeparatorItem } from '../model';

export interface DaySeparatorProps {
  item: DaySeparatorItem;
}

/** Centred "Today" / "Yesterday 11:12 PM" / "Mon, Dec 7" between days. */
export function DaySeparator({ item }: DaySeparatorProps) {
  const { t } = useTranslation('chat');
  const dates = useDates();
  const label =
    item.day === 'today'
      ? t('common:time.today')
      : item.day === 'yesterday'
        ? `${t('common:time.yesterday')} ${dates.time(item.at)}`
        : dates.day(item.at, { weekday: 'short' });
  return (
    <div role="separator" aria-label={label} className="flex items-center gap-3 py-1">
      <span className="h-px flex-1 bg-line" />
      <span className="text-xs text-fg-muted">{label}</span>
      <span className="h-px flex-1 bg-line" />
    </div>
  );
}
