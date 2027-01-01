import { useEffect, type ReactNode } from 'react';
import { useLocation } from 'react-router';
import { useTabs, type WorkspaceTab } from './tabs-store';

/**
 * Names the tab for the current page. Call once at the top of every routed page:
 *
 *   usePageTab({ title: t('title'), icon: <ListChecks /> });
 */
export function usePageTab(meta: {
  title: string;
  icon?: ReactNode;
  state?: WorkspaceTab['state'];
}) {
  const { pathname } = useLocation();
  const describe = useTabs((state) => state.describe);
  const { title, icon, state } = meta;

  useEffect(() => {
    describe(pathname, { title, icon, state });
    document.title = title ? `${title} — Koda` : 'Koda';
    // eslint-disable-next-line react-hooks/exhaustive-deps -- icon is a fresh element every render
  }, [describe, pathname, title, state]);
}
