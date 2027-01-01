import { motion } from 'motion/react';
import { useTranslation } from 'react-i18next';
import { spring } from '@/design-system/tokens';
import { cn } from '@/shared/lib/cn';
import { settingsBreaks, settingsPages, type SettingsPageId } from '../lib/settings-index';

export interface SettingsNavProps {
  /** The open page; none while a search shows rows of every page. */
  active: SettingsPageId | null;
  /** Pages that the search found something on. */
  found: ReadonlySet<SettingsPageId> | null;
  onSelect: (page: (typeof settingsPages)[number]) => void;
  /** One line to swipe, for a narrow page. */
  compact: boolean;
}

/** The pages of the settings as plain words; a small mark glides to the open one. */
export function SettingsNav({ active, found, onSelect, compact }: SettingsNavProps) {
  const { t } = useTranslation('settings');
  return (
    <nav
      aria-label={t('title')}
      className={cn(
        'shrink-0',
        compact
          ? '[scrollbar-width:none] overflow-x-auto px-6 pb-2'
          : 'w-[14em] overflow-y-auto py-2 pl-6 text-base',
      )}
    >
      <ul className={cn('flex', compact ? 'gap-5' : 'flex-col')}>
        {settingsPages.map((page) => {
          const current = page.id === active;
          return (
            <li
              key={page.id}
              className={cn('relative', !compact && settingsBreaks.has(page.id) && 'mt-5')}
            >
              {current ? (
                <motion.span
                  aria-hidden
                  layoutId="settings-nav-mark"
                  transition={spring.control}
                  className={cn(
                    'absolute rounded-full bg-fg',
                    compact ? 'inset-x-0 bottom-0 h-0.5' : 'top-1/2 left-0 -mt-2 h-4 w-0.5',
                  )}
                />
              ) : null}
              <button
                type="button"
                aria-current={current ? 'page' : undefined}
                onClick={() => onSelect(page)}
                className={cn(
                  'h-9 rounded-sm whitespace-nowrap transition-colors duration-(--duration-fast)',
                  compact ? 'text-sm' : 'w-full truncate pl-4 text-left',
                  current ? 'font-medium text-fg' : 'text-fg-muted hover:text-fg',
                  found && !found.has(page.id) && 'text-fg-faint',
                )}
              >
                {t(`pages.${page.id}`)}
              </button>
            </li>
          );
        })}
      </ul>
    </nav>
  );
}
