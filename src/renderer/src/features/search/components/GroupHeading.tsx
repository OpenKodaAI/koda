import { useTranslation } from 'react-i18next';
import { Kbd } from '@/design-system/primitives';

export interface GroupHeadingProps {
  label: string;
  /** Show the "Tab to filter" hint (the active row is in this group). */
  filterHint?: boolean;
  tone?: 'default' | 'warning';
}

/** Small header above a result group. */
export function GroupHeading({ label, filterHint, tone = 'default' }: GroupHeadingProps) {
  const { t } = useTranslation('search');
  return (
    <span className="flex h-7 items-center justify-between px-3 pt-1 text-2xs font-medium">
      <span className={tone === 'warning' ? 'text-fg-secondary' : 'text-fg-muted'}>{label}</span>
      {filterHint ? (
        <span className="flex animate-fade-in items-center gap-1 text-fg-faint">
          <Kbd keys={['tab']} bare className="text-2xs text-fg-faint" />
          {t('tabToFilter')}
        </span>
      ) : null}
    </span>
  );
}
