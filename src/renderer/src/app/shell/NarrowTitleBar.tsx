import { ChevronLeft, Search } from 'lucide-react';
import { useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useLocation } from 'react-router';
import { IconButton } from '@/design-system/primitives';
import { cn } from '@/shared/lib/cn';
import {
  isPanelOpen,
  useHasRightPanel,
  useLayout,
  useTabs,
  type PageBarSlots,
} from '@/shared/layout';
import { isPlace } from './narrow-places';
import { PanelToggle } from './PanelToggle';
import { tabFallback } from './tab-title';
import { useHistoryNav } from './use-history-nav';

/**
 * The one bar of a narrow window. A page puts its own name and buttons into it (`InPageBar`), so
 * nothing is said twice. What the page leaves empty the shell fills: an arrow back, the name, search.
 */
export function NarrowTitleBar({ onSlots }: { onSlots: (slots: PageBarSlots) => void }) {
  const { t } = useTranslation('sidebar');
  const { pathname } = useLocation();
  const sheet = useLayout((state) => state.sidebarSheet);
  // What repeats the page in numbers has no place on a phone.
  const context = useLayout((state) => state.panelKind === 'context');
  const provided = useHasRightPanel();
  const hasPanel = context && provided;
  const back = useNarrowBack();
  const tab = useTabs((state) => state.tabs.find((one) => one.id === state.activeId));
  const { navKey } = tabFallback(pathname);
  // The greeting of Home is its title.
  const name = pathname === '/home' ? '' : tab?.title || (navKey ? t(`common:nav.${navKey}`) : '');
  const [lead, setLead] = useState<HTMLElement | null>(null);
  const [title, setTitle] = useState<HTMLElement | null>(null);
  const [actions, setActions] = useState<HTMLElement | null>(null);
  useEffect(() => onSlots({ lead, title, actions }), [lead, title, actions, onSlots]);

  return (
    <header className="shrink-0 bg-canvas pt-[env(safe-area-inset-top)] select-none">
      {sheet ? (
        <h1 className="flex h-13 items-center px-5 text-lg font-medium text-fg">
          {t('destinations.chats')}
        </h1>
      ) : null}
      {/* The places stay: a page goes on behind the list, with what it put here. */}
      <div className={cn('flex h-13 items-center gap-1 px-2', sheet && 'hidden')}>
        <span ref={setLead} className="peer/lead contents" />
        {back ? (
          <IconButton
            size="lg"
            label={t('shell.back')}
            onClick={back}
            className="peer-[:not(:empty)]/lead:hidden"
          >
            <ChevronLeft strokeWidth={1.75} className="size-5.5" />
          </IconButton>
        ) : null}
        <div
          ref={setTitle}
          className="peer/title flex min-w-0 flex-1 items-center gap-2.5 px-2 empty:hidden"
        />
        <p className="min-w-0 flex-1 truncate px-2 text-lg font-medium text-fg peer-[:not(:empty)]/title:hidden">
          {name}
        </p>
        <div ref={setActions} className="flex shrink-0 items-center gap-1.5 empty:hidden" />
        <IconButton
          size="lg"
          label={t('search')}
          onClick={() => useLayout.getState().setSearchOpen(true)}
          className="peer-[:not(:empty)]/title:hidden"
        >
          <Search strokeWidth={1.75} />
        </IconButton>
        {hasPanel ? <PanelToggle narrow /> : null}
      </div>
    </header>
  );
}

/** Where the arrow leads: out of the panel, to the list a conversation came from, or a page back. */
function useNarrowBack(): (() => void) | undefined {
  const { pathname, key } = useLocation();
  const { canBack, back } = useHistoryNav();
  const open = useLayout(isPanelOpen);
  const provided = useHasRightPanel();
  const panel = open && provided;
  const fromSheet = useLayout((state) => state.sheetLeadsTo === key);
  const { setRightPanelOpen, setSidebarSheet } = useLayout.getState();
  if (panel) return () => setRightPanelOpen(false);
  if (isPlace(pathname)) return undefined;
  const chat = pathname.startsWith('/chat/');
  if (fromSheet || (chat && !canBack)) return () => setSidebarSheet(true);
  return canBack ? back : undefined;
}
