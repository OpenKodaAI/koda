import { useCallback, type MouseEvent } from 'react';
import { useLocation, useNavigate } from 'react-router';
import { useTabs } from '@/shared/layout';
import { platform } from '@/shared/lib/platform';

/** True when the click asks for a new tab (⌘/Ctrl-click or middle click). */
export function wantsNewTab(event?: Pick<MouseEvent, 'metaKey' | 'ctrlKey' | 'button'>): boolean {
  if (!event) return false;
  if (event.button === 1) return true;
  return platform === 'mac' ? event.metaKey : event.ctrlKey;
}

/** Navigation for sidebar rows: plain click reuses the active tab, mod+click opens a new one. */
export function useSidebarNav() {
  const navigate = useNavigate();
  const { pathname } = useLocation();
  const open = useTabs((state) => state.open);

  const go = useCallback(
    (path: string, event?: Pick<MouseEvent, 'metaKey' | 'ctrlKey' | 'button'>) => {
      if (wantsNewTab(event)) open(path);
      navigate(path);
    },
    [navigate, open],
  );

  const openInNewTab = useCallback(
    (path: string) => {
      open(path);
      navigate(path);
    },
    [navigate, open],
  );

  return { go, openInNewTab, pathname };
}

/** Whether `pathname` is at `path` or below it. */
export function isUnder(pathname: string, path: string): boolean {
  return pathname === path || pathname.startsWith(`${path}/`);
}
