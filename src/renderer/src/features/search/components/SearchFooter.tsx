import { useTranslation } from 'react-i18next';
import { Kbd } from '@/design-system/primitives';

/** 32px row of keyboard hints. A finger has no use for them. */
export function SearchFooter() {
  const { t } = useTranslation('search');
  const hints: { keys: string[]; label: string }[] = [
    { keys: ['up', 'down'], label: t('footer.navigate') },
    { keys: ['enter'], label: t('footer.open') },
    { keys: ['mod', 'enter'], label: t('footer.newTab') },
    { keys: ['tab'], label: t('footer.filter') },
  ];
  return (
    <div className="flex h-8 shrink-0 items-center gap-4 px-4 text-xs text-fg-muted touch:hidden">
      {hints.map((hint) => (
        <span key={hint.label} className="flex items-center gap-1.5">
          <Kbd keys={hint.keys} />
          {hint.label}
        </span>
      ))}
    </div>
  );
}
