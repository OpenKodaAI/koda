import { ChevronLeft, ChevronRight } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { IconButton } from '@/design-system/primitives';

export interface PendingPagerProps {
  index: number;
  total: number;
  onGo: (index: number) => void;
  /** Only the way on, which goes round: a phone has room for one control. */
  next?: boolean;
}

/** "1/3" with the way to the other requests. Nothing when there is one. */
export function PendingPager({ index, total, onGo, next }: PendingPagerProps) {
  const { t } = useTranslation('chat');
  if (total < 2) return null;
  const go = (step: number) => () => onGo((index + step + total) % total);
  const place = <span className="text-xs text-fg-muted tabular">{`${index + 1}/${total}`}</span>;
  if (next)
    return (
      <button
        type="button"
        onClick={go(1)}
        className="flex h-9 shrink-0 items-center gap-0.5 rounded-full px-1.5 text-fg-muted active:bg-hover"
      >
        {place}
        <span className="sr-only">{t('pending.next')}</span>
        <ChevronRight strokeWidth={1.75} className="size-4" aria-hidden />
      </button>
    );
  return (
    <div className="flex shrink-0 items-center">
      <IconButton label={t('pending.previous')} size="sm" onClick={go(-1)}>
        <ChevronLeft strokeWidth={1.75} />
      </IconButton>
      {place}
      <IconButton label={t('pending.next')} size="sm" onClick={go(1)}>
        <ChevronRight strokeWidth={1.75} />
      </IconButton>
    </div>
  );
}
