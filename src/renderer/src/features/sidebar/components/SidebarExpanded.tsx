import { ScrollArea } from '@/design-system/primitives';
import { useSidebarContext } from '../hooks/sidebar-context';
import { useSidebarStore } from '../lib/sidebar-store';
import { Destinations } from './Destinations';
import { SectionList } from './SectionList';
import { SidebarFooter } from './SidebarFooter';
import { SidebarHeader } from './SidebarHeader';
import { SidebarSkeleton } from './SidebarSkeleton';

export interface SidebarExpandedProps {
  /** List the places of the workspace too: a narrow window does not always show its navigation. */
  places?: boolean;
}

/** Full sidebar: search, user sections, account. The places are in the navigation under the page. */
export function SidebarExpanded({ places }: SidebarExpandedProps) {
  const { ready } = useSidebarContext();
  const sections = useSidebarStore((state) => state.sections);

  return (
    <div className="@container flex h-full min-w-0 flex-col">
      <SidebarHeader />
      {places ? <Destinations /> : null}
      <ScrollArea className="min-h-0 flex-1" viewportClassName="px-2 pb-3">
        {ready && sections ? <SectionList sections={sections} /> : <SidebarSkeleton />}
      </ScrollArea>
      <SidebarFooter />
    </div>
  );
}
