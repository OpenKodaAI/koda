import { motion } from 'motion/react';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { ResizeHandle } from '@/design-system/primitives';
import { duration, ease } from '@/design-system/tokens';
import { Sidebar } from '@/features/sidebar';
import { SIDEBAR_MAX, SIDEBAR_MIN, useLayout } from '@/shared/layout';
import { useReducedMotion } from '@/shared/preferences';

const RAIL_WIDTH = 52;
const DEFAULT_WIDTH = 280;

/** Holds the sidebar on the frame: resizable 220–420, tweening to the 52px rail when collapsed. */
export function SidebarDock() {
  const { t } = useTranslation('sidebar');
  const reduced = useReducedMotion();
  const collapsed = useLayout((state) => state.sidebarCollapsed);
  const width = useLayout((state) => state.sidebarWidth);
  const setWidth = useLayout((state) => state.setSidebarWidth);
  const [resizing, setResizing] = useState(false);

  return (
    <motion.div
      className="relative h-full shrink-0"
      initial={false}
      animate={{ width: collapsed ? RAIL_WIDTH : width }}
      transition={{ duration: reduced || resizing ? 0 : duration.slow, ease: ease.out }}
    >
      <Sidebar
        width={width}
        handle={
          collapsed ? null : (
            <ResizeHandle
              side="right"
              label={t('shell.resizeSidebar')}
              value={width}
              min={SIDEBAR_MIN}
              max={SIDEBAR_MAX}
              onResize={(delta) => {
                setResizing(true);
                setWidth(useLayout.getState().sidebarWidth + delta);
              }}
              onResizeEnd={() => setResizing(false)}
              onDoubleClick={() => setWidth(DEFAULT_WIDTH)}
              className="right-0"
            />
          )
        }
      />
    </motion.div>
  );
}
