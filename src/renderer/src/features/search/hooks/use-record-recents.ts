import { useEffect } from 'react';
import { useLocation } from 'react-router';
import { useSearchStore } from '../store';

const IGNORED = new Set(['/', '/welcome']);

/** Remembers the pages the user visits, for the "Recent" group. */
export function useRecordRecents(): void {
  const { pathname } = useLocation();
  const addRecent = useSearchStore((state) => state.addRecent);
  useEffect(() => {
    if (!IGNORED.has(pathname)) addRecent(pathname);
  }, [pathname, addRecent]);
}
