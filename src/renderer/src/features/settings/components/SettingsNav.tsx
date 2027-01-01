import { Search } from 'lucide-react';
import type { Ref } from 'react';
import { useTranslation } from 'react-i18next';
import { IconButton, SearchInput, Tooltip } from '@/design-system/primitives';
import { cn } from '@/shared/lib/cn';
import { settingsNavGroups, type SettingsSectionId } from '../lib/settings-index';
import { sectionIcons } from './section-icons';

export interface SettingsNavProps {
  active: SettingsSectionId;
  onSelect: (section: SettingsSectionId) => void;
  query: string;
  onQueryChange: (query: string) => void;
  /** Matches per section while searching. */
  counts: Partial<Record<SettingsSectionId, number>> | null;
  searchRef?: Ref<HTMLInputElement>;
  /** Icons only, for a narrow page. The search button calls `onExpand`. */
  compact: boolean;
  onExpand: () => void;
}

/** Left column: search plus the list of sections. */
export function SettingsNav({
  active,
  onSelect,
  query,
  onQueryChange,
  counts,
  searchRef,
  compact,
  onExpand,
}: SettingsNavProps) {
  const { t } = useTranslation('settings');

  return (
    <nav
      aria-label={t('title')}
      className={cn(
        'flex shrink-0 flex-col gap-3 border-r border-line p-3 text-sm',
        // Width in em so the nav grows with the user's font size and the search hint fits.
        compact ? 'w-14 items-center' : 'w-[17em]',
      )}
    >
      {compact ? (
        <Tooltip content={t('search.placeholder')} side="right">
          <IconButton label={t('search.placeholder')} onClick={onExpand}>
            <Search strokeWidth={1.75} />
          </IconButton>
        </Tooltip>
      ) : (
        <SearchInput
          ref={searchRef}
          value={query}
          onValueChange={onQueryChange}
          placeholder={t('search.placeholder')}
          aria-label={t('search.placeholder')}
          clearLabel={t('common:actions.clear')}
          kbd={['mod', 'F']}
        />
      )}
      <div className="flex min-h-0 flex-col gap-3 overflow-y-auto">
        {settingsNavGroups.map((group) => (
          <div key={group.id} className="flex flex-col gap-0.5">
            {compact ? null : (
              <h2
                id={`settings-nav-${group.id}`}
                className="px-2 text-2xs font-medium text-fg-muted"
              >
                {t(`nav.${group.id}`)}
              </h2>
            )}
            <ul
              className="flex flex-col gap-px"
              aria-labelledby={compact ? undefined : `settings-nav-${group.id}`}
              aria-label={compact ? t(`nav.${group.id}`) : undefined}
            >
              {group.sections.map((section) => {
                const Icon = sectionIcons[section];
                const count = counts?.[section] ?? 0;
                const dimmed = counts !== null && count === 0;
                const current = counts === null && section === active;
                const label = t(`sections.${section}`);
                return (
                  <li key={section}>
                    <Tooltip content={compact ? label : ''} side="right">
                      <button
                        type="button"
                        aria-current={current ? 'page' : undefined}
                        aria-label={compact ? label : undefined}
                        onClick={() => onSelect(section)}
                        className={cn(
                          'flex h-7 w-full items-center justify-center gap-2.5 rounded-md px-2 text-sm transition-colors duration-(--duration-fast)',
                          current
                            ? 'bg-selected text-fg'
                            : 'text-fg-secondary hover:bg-hover hover:text-fg',
                          dimmed && 'text-fg-faint',
                        )}
                      >
                        <Icon strokeWidth={1.75} className="size-4 shrink-0" />
                        {compact ? null : (
                          <span className="min-w-0 flex-1 truncate text-left">{label}</span>
                        )}
                        {!compact && counts !== null && count > 0 ? (
                          <span className="text-xs text-fg-muted tabular">{count}</span>
                        ) : null}
                      </button>
                    </Tooltip>
                  </li>
                );
              })}
            </ul>
          </div>
        ))}
      </div>
    </nav>
  );
}
