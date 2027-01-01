import { motion } from 'motion/react';
import { useEffect, useRef } from 'react';
import { useLocation } from 'react-router';
import { spring } from '@/design-system/tokens';
import { Sidebar } from '@/features/sidebar';
import { useLayout } from '@/shared/layout';
import { cn } from '@/shared/lib/cn';
import { useReducedMotion } from '@/shared/preferences';
import { useWindowWidth } from '@/shared/hooks/use-window-width';

/** The conversations of a narrow window: a page of their own, gone with the choice that is made. */
export function SidebarSheet() {
  const reduced = useReducedMotion();
  const open = useLayout((state) => state.sidebarSheet);
  const width = useWindowWidth();
  const { key } = useLocation();
  const last = useRef(key);
  useEffect(() => {
    if (last.current === key) return;
    last.current = key;
    const { sidebarSheet, setSidebarSheet, setSheetLeadsTo } = useLayout.getState();
    if (!sidebarSheet) return;
    setSheetLeadsTo(key);
    setSidebarSheet(false);
  }, [key]);
  useEffect(() => {
    if (!open) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape' && !event.defaultPrevented)
        useLayout.getState().setSidebarSheet(false);
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [open]);

  return (
    <motion.div
      inert={!open}
      initial={false}
      animate={{ opacity: open ? 1 : 0, y: open ? 0 : 12 }}
      transition={reduced ? { duration: 0 } : spring.page}
      className={cn('absolute inset-0 z-40 bg-canvas', !open && 'pointer-events-none')}
    >
      <Sidebar width={width} expanded />
    </motion.div>
  );
}
