import { Search, X } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { Kbd } from '@/design-system/primitives';
import { useLayout } from '@/shared/layout';
import { useSidebarStore } from '../lib/sidebar-store';
import { AddMenu } from './AddMenu';

/** Search (opens quick search) and the `+` create menu. A filter shows only while it is on. */
export function SidebarHeader() {
  const { t } = useTranslation('sidebar');
  const setSearchOpen = useLayout((state) => state.setSearchOpen);
  const unreadOnly = useSidebarStore((state) => state.unreadOnly);
  const setUnreadOnly = useSidebarStore((state) => state.setUnreadOnly);

  return (
    <div className="flex flex-col gap-2 px-3 pt-1 pb-2">
      <div className="flex items-center gap-1.5">
        <button
          type="button"
          onClick={() => setSearchOpen(true)}
          className="group flex h-control-md min-w-0 flex-1 items-center gap-2 rounded-full bg-control pr-2 pl-3 text-sm text-fg-muted transition-[background-color,color] duration-(--duration-fast) outline-none hover:bg-control-hover hover:text-fg focus-visible:ring-2 focus-visible:ring-ring"
        >
          <Search strokeWidth={1.75} className="size-3.5 shrink-0" />
          <span className="min-w-0 flex-1 truncate text-left">{t('search')}</span>
          {/* A key on a field on the frame: two fills under the letter. */}
          <Kbd keys={['mod', 'K']} className="shrink-0 text-fg-secondary" />
        </button>
        <AddMenu />
      </div>
      {unreadOnly ? (
        <button
          type="button"
          onClick={() => setUnreadOnly(false)}
          aria-label={t('showAll')}
          className="flex h-6 items-center gap-1 self-start rounded-full bg-control pr-1.5 pl-2.5 text-xs text-fg outline-none hover:bg-control-hover focus-visible:ring-2 focus-visible:ring-ring"
        >
          {t('unreadOnly')}
          <X strokeWidth={1.75} className="size-3 text-fg-muted" />
        </button>
      ) : null}
    </div>
  );
}
