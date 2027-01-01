import { createContext, use } from 'react';
import type { SidebarData } from './use-sidebar-data';

export const SidebarDataContext = createContext<SidebarData | null>(null);

/** Sidebar data loaded once by `<Sidebar>` and shared by its rows. */
export function useSidebarContext(): SidebarData {
  const data = use(SidebarDataContext);
  if (!data) throw new Error('Sidebar parts must render inside <Sidebar>.');
  return data;
}
