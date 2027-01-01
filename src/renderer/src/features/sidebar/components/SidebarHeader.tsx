import { ListFilter, Search } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { IconButton, Kbd, Tooltip } from '@/design-system/primitives';
import { useLayout } from '@/shared/layout';
import { useSidebarStore } from '../lib/sidebar-store';
import { AddMenu } from './AddMenu';

/** Search field (opens quick search), unread filter and the `+` create menu. */
export function SidebarHeader() {
  const { t } = useTranslation('sidebar');
  const setSearchOpen = useLayout((state) => state.setSearchOpen);
  const unreadOnly = useSidebarStore((state) => state.unreadOnly);
  const setUnreadOnly = useSidebarStore((state) => state.setUnreadOnly);

  return (
    <div className="flex items-center gap-1 px-2 pt-1 pb-2">
      <button
        type="button"
        onClick={() => setSearchOpen(true)}
        className="group flex h-control-md min-w-0 flex-1 items-center gap-2 rounded-md border border-line bg-surface pr-1.5 pl-2.5 text-sm text-fg-muted transition-[border-color,color] duration-(--duration-fast) outline-none hover:border-line-strong hover:text-fg-secondary focus-visible:ring-2 focus-visible:ring-ring"
      >
        <Search strokeWidth={1.75} className="size-4 shrink-0" />
        <span className="min-w-0 flex-1 truncate text-left">{t('searchHint')}</span>
        <Kbd keys={['mod', 'K']} className="shrink-0" />
      </button>
      <Tooltip content={unreadOnly ? t('showAll') : t('unreadOnly')}>
        <IconButton
          label={t('unreadOnly')}
          size="md"
          active={unreadOnly}
          aria-pressed={unreadOnly}
          onClick={() => setUnreadOnly(!unreadOnly)}
        >
          <ListFilter strokeWidth={1.75} />
        </IconButton>
      </Tooltip>
      <AddMenu />
    </div>
  );
}
