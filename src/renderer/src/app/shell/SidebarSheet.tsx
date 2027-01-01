import { motion } from 'motion/react';
import { useEffect } from 'react';
import { useLocation } from 'react-router';
import { duration, ease } from '@/design-system/tokens';
import { Sidebar } from '@/features/sidebar';
import { useLayout } from '@/shared/layout';
import { cn } from '@/shared/lib/cn';
import { useReducedMotion } from '@/shared/preferences';
import { useWindowWidth } from './use-window-width';

/** What stays of the page beside the open sidebar, wide enough to close it with a thumb. */
const BESIDE = 56;
const WIDTH = 320;

/** The sidebar of a narrow window: over the page, and gone with the choice that the person makes. */
export function SidebarSheet() {
  const reduced = useReducedMotion();
  const open = useLayout((state) => state.sidebarSheet);
  const setOpen = useLayout((state) => state.setSidebarSheet);
  const width = Math.min(WIDTH, useWindowWidth() - BESIDE);
  const { key } = useLocation();
  useEffect(() => setOpen(false), [key, setOpen]);
  useEffect(() => {
    if (!open) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape' && !event.defaultPrevented) setOpen(false);
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [open, setOpen]);
  const transition = { duration: reduced ? 0 : duration.slow, ease: ease.out };

  return (
    <>
      <motion.button
        type="button"
        tabIndex={-1}
        // The button in the title bar does the same and has the name.
        aria-hidden
        initial={false}
        animate={{ opacity: open ? 1 : 0 }}
        transition={transition}
        onClick={() => setOpen(false)}
        className={cn('absolute inset-0 z-30 bg-scrim', !open && 'pointer-events-none')}
      />
      <motion.div
        inert={!open}
        initial={false}
        animate={{ x: open ? 0 : -width }}
        transition={transition}
        style={{ width }}
        className={cn(
          'absolute inset-y-0 left-0 z-40 rounded-r-xl bg-frame',
          open ? 'shadow-lg' : 'invisible',
        )}
      >
        <Sidebar width={width} expanded />
      </motion.div>
    </>
  );
}
