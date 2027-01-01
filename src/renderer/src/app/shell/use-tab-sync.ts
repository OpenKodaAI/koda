import { useLayoutEffect } from 'react';
import { useLocation } from 'react-router';
import { useTabs } from '@/shared/layout';

/**
 * Keeps the active tab pointed at the current route. A layout effect, so it lands before the
 * page's own `usePageTab` effect names the tab.
 */
export function useTabSync() {
  const { pathname } = useLocation();
  const syncActive = useTabs((state) => state.syncActive);

  useLayoutEffect(() => {
    syncActive(pathname);
  }, [pathname, syncActive]);
}
