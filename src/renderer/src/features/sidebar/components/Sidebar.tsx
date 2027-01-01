import type { ReactNode } from 'react';
import { AnimatePresence, motion } from 'motion/react';
import { useTranslation } from 'react-i18next';
import { fade, useVariants } from '@/design-system/motion';
import { useLayout } from '@/shared/layout';
import { SidebarDataContext } from '../hooks/sidebar-context';
import { useSidebarData } from '../hooks/use-sidebar-data';
import { CreateDialog } from './CreateDialog';
import { SidebarExpanded } from './SidebarExpanded';
import { SidebarRail } from './SidebarRail';

export interface SidebarProps {
  /** Width of the expanded sidebar; content keeps it while the dock animates. */
  width: number;
  /** Never the rail: a narrow window shows the sidebar over the page, with all of it. */
  expanded?: boolean;
  /** The dock's resize handle, kept inside the landmark. */
  handle?: ReactNode;
}

/**
 * The workspace sidebar. The shell owns its dock (width, resize, collapse tween);
 * this renders the expanded layout or the 52px rail, cross-fading between them.
 */
export function Sidebar({ width, handle, expanded = false }: SidebarProps) {
  const { t } = useTranslation('sidebar');
  const data = useSidebarData();
  const collapsed = useLayout((state) => state.sidebarCollapsed) && !expanded;
  const variants = useVariants(fade);

  return (
    <SidebarDataContext value={data}>
      <aside aria-label={t('title')} className="relative h-full overflow-hidden">
        <AnimatePresence initial={false} mode="popLayout">
          <motion.div
            key={collapsed ? 'rail' : 'expanded'}
            variants={variants}
            initial="hidden"
            animate="visible"
            exit="exit"
            className="absolute inset-y-0 left-0"
            style={{ width: collapsed ? undefined : width }}
          >
            {collapsed ? <SidebarRail /> : <SidebarExpanded account={!expanded} />}
          </motion.div>
        </AnimatePresence>
        {handle}
      </aside>
      <CreateDialog />
    </SidebarDataContext>
  );
}
