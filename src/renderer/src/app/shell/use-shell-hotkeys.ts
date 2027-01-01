import { useCallback, useEffect } from 'react';
import { useNavigate } from 'react-router';
import { openQuickSearch } from '@/features/search';
import { useLayout, useTabs } from '@/shared/layout';
import { useHotkey } from '@/shared/hooks/use-hotkey';
import { platform } from '@/shared/lib/platform';
import { useHistoryNav } from './use-history-nav';

/** Global shortcuts owned by the window frame. */
export function useShellHotkeys() {
  const navigate = useNavigate();
  const { back, forward } = useHistoryNav();

  const openSearch = useCallback(() => openQuickSearch(), []);
  const newChat = useCallback(() => openQuickSearch('new-chat'), []);
  const newTab = useCallback(() => openQuickSearch('new-tab'), []);
  const toggleSidebar = useCallback(() => useLayout.getState().toggleSidebar(), []);
  const toggleRightPanel = useCallback(() => useLayout.getState().toggleRightPanel(), []);
  const openSettings = useCallback(() => navigate('/settings'), [navigate]);
  const openShortcuts = useCallback(() => navigate('/settings/shortcuts'), [navigate]);

  const closeTab = useCallback(() => {
    const { activeId, close } = useTabs.getState();
    const path = close(activeId);
    if (path) navigate(path);
  }, [navigate]);

  const switchTab = useCallback(
    (event: KeyboardEvent) => {
      const { tabs, activate } = useTabs.getState();
      const n = Number(event.key);
      const tab = n === 9 ? tabs.at(-1) : tabs[n - 1];
      if (!tab) return;
      activate(tab.id);
      navigate(tab.path);
    },
    [navigate],
  );

  useHotkey('mod+k', openSearch);
  useHotkey('mod+n', newChat);
  useHotkey('mod+t', newTab);
  useHotkey('mod+b', toggleSidebar);
  useHotkey('mod+.', toggleRightPanel);
  useHotkey('mod+,', openSettings);
  useHotkey('mod+/', openShortcuts);
  useHotkey('mod+w', closeTab);
  useHotkey('mod+[', back);
  useHotkey('mod+]', forward);

  // mod+1…9 switch tabs (9 is always the last one), like a browser.
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      const mod = platform === 'mac' ? event.metaKey : event.ctrlKey;
      if (!mod || event.shiftKey || event.altKey || !/^[1-9]$/.test(event.key)) return;
      event.preventDefault();
      switchTab(event);
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [switchTab]);
}
