import { useTranslation } from 'react-i18next';

/** How many times the same thing happened, when it is more than once (L25 §5.5). */
export function ItemCount({ count }: { count: number }) {
  const { t } = useTranslation('inbox');
  if (count < 2) return null;
  return (
    <span className="shrink-0 rounded-sm bg-hover px-1 text-2xs text-fg-muted tabular">
      <span aria-hidden>×{count}</span>
      <span className="sr-only">{t('times', { count })}</span>
    </span>
  );
}
