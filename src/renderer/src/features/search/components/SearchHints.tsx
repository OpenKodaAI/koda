import { useTranslation } from 'react-i18next';
import { SCOPE_PREFIXES } from '../lib/scope';

/** One quiet line teaching the scope prefixes, under the empty-query view. */
export function SearchHints() {
  const { t } = useTranslation('search');
  return (
    <p className="flex flex-wrap items-center gap-x-3 gap-y-1 px-5 pt-1 pb-2 text-xs text-fg-muted">
      {t('hints.type')}
      {Object.entries(SCOPE_PREFIXES).map(([prefix, scope]) => (
        <span key={prefix} className="flex items-center gap-1">
          <kbd className="inline-flex h-5 min-w-5 items-center justify-center rounded-xs border border-line bg-hover px-1 font-mono text-2xs text-fg-secondary">
            {prefix}
          </kbd>
          {t(`scopes.${scope}`)}
        </span>
      ))}
    </p>
  );
}
