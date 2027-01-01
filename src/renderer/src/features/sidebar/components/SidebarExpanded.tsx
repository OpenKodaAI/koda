import { ScrollArea } from '@/design-system/primitives';
import { useSidebarContext } from '../hooks/sidebar-context';
import { useSidebarStore } from '../lib/sidebar-store';
import { Destinations } from './Destinations';
import { SectionList } from './SectionList';
import { SidebarFooter } from './SidebarFooter';
import { SidebarHeader } from './SidebarHeader';
import { SidebarSkeleton } from './SidebarSkeleton';

/** Full sidebar: search, destinations, user sections, footer. */
export function SidebarExpanded() {
  const { ready } = useSidebarContext();
  const sections = useSidebarStore((state) => state.sections);

  return (
    <div className="@container flex h-full min-w-0 flex-col">
      <SidebarHeader />
      <Destinations />
      <ScrollArea className="mt-1 min-h-0 flex-1" viewportClassName="px-2 pb-3">
        {ready && sections ? <SectionList sections={sections} /> : <SidebarSkeleton />}
      </ScrollArea>
      <SidebarFooter />
    </div>
  );
}
