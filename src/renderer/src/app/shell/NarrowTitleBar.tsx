import { ChevronLeft, PanelLeft, PanelRight, Search } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { useLocation } from 'react-router';
import { IconButton } from '@/design-system/primitives';
import { isPanelOpen, useHasRightPanel, useLayout, useTabs } from '@/shared/layout';
import { tabFallback } from './tab-title';
import { useHistoryNav } from './use-history-nav';

/** The title bar of a narrow window: the sidebar, back, where you are, search and the panel. */
export function NarrowTitleBar() {
  const { t } = useTranslation('sidebar');
  const { pathname } = useLocation();
  const { canBack, back } = useHistoryNav();
  const sheet = useLayout((state) => state.sidebarSheet);
  const panelOpen = useLayout(isPanelOpen);
  const { setSidebarSheet, setSearchOpen, toggleRightPanel } = useLayout.getState();
  const hasPanel = useHasRightPanel();
  const tab = useTabs((state) => state.tabs.find((one) => one.id === state.activeId));
  const { navKey } = tabFallback(pathname);
  const title = tab?.title || (navKey ? t(`common:nav.${navKey}`) : '');

  return (
    <header className="box-content flex h-12 shrink-0 items-center gap-1 px-2 pt-[env(safe-area-inset-top)] select-none">
      <IconButton
        size="lg"
        label={t('shell.toggleSidebar')}
        aria-expanded={sheet}
        onClick={() => setSidebarSheet(!sheet)}
      >
        <PanelLeft strokeWidth={1.75} />
      </IconButton>
      <IconButton size="lg" label={t('shell.back')} disabled={!canBack} onClick={back}>
        <ChevronLeft strokeWidth={1.75} />
      </IconButton>
      <p className="min-w-0 flex-1 truncate text-center text-sm font-medium text-fg">{title}</p>
      <IconButton size="lg" label={t('search')} onClick={() => setSearchOpen(true)}>
        <Search strokeWidth={1.75} />
      </IconButton>
      {hasPanel ? (
        <IconButton
          size="lg"
          label={t('shell.toggleRightPanel')}
          active={panelOpen}
          aria-expanded={panelOpen}
          onClick={toggleRightPanel}
        >
          <PanelRight strokeWidth={1.75} />
        </IconButton>
      ) : null}
    </header>
  );
}
