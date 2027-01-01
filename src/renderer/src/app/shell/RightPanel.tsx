import { motion } from 'motion/react';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { ResizeHandle } from '@/design-system/primitives';
import { spring } from '@/design-system/tokens';
import {
  RIGHT_PANEL_MAX,
  RIGHT_PANEL_MIN,
  RightPanelSlot,
  isPanelOpen,
  useHasRightPanel,
  useLayout,
} from '@/shared/layout';
import { cn } from '@/shared/lib/cn';
import { useReducedMotion } from '@/shared/preferences';
import { NARROW_BELOW, useWindowWidth } from '@/shared/hooks/use-window-width';

const DEFAULT_WIDTH = 360;
const GAP = 8;

export interface RightPanelProps {
  /** Float over the page (narrow windows) instead of pushing it. */
  overlay: boolean;
}

/**
 * The contextual panel. The slot stays mounted (so page content keeps its state) while the card
 * tweens its width open and closed; on narrow windows it slides in over the page instead.
 */
export function RightPanel({ overlay }: RightPanelProps) {
  const { t } = useTranslation('sidebar');
  const reduced = useReducedMotion();
  const has = useHasRightPanel();
  const open = useLayout(isPanelOpen);
  const windowWidth = useWindowWidth();
  // On a phone the panel is a page of its own, and the arrow of the bar leads out of it.
  const page = windowWidth < NARROW_BELOW;
  const chosen = useLayout((state) => state.rightPanelWidth);
  const width = page ? windowWidth : Math.min(chosen, windowWidth - 24);
  const setWidth = useLayout((state) => state.setRightPanelWidth);
  const setOpen = useLayout((state) => state.setRightPanelOpen);
  const [resizing, setResizing] = useState(false);
  const visible = has && open;
  const transition = reduced || resizing ? { duration: 0 } : spring.page;

  return (
    <>
      {overlay && !page ? (
        <motion.button
          type="button"
          tabIndex={-1}
          aria-label={t('shell.toggleRightPanel')}
          initial={false}
          animate={{ opacity: visible ? 0.5 : 0 }}
          transition={transition}
          onClick={() => setOpen(false)}
          className={cn(
            'absolute inset-0 z-20 cursor-default rounded-panel bg-scrim',
            !visible && 'pointer-events-none',
          )}
        />
      ) : null}
      <motion.div
        inert={!visible}
        aria-label={t('shell.panel')}
        role="complementary"
        initial={false}
        animate={
          overlay
            ? { width: width, x: visible ? 0 : 24 }
            : { width: visible ? width + GAP : 0, x: 0 }
        }
        transition={transition}
        className={cn(
          'h-full shrink-0 transition-opacity duration-(--duration-base)',
          visible ? 'opacity-100' : 'opacity-0',
          overlay
            ? page
              ? 'absolute inset-y-0 right-0 z-30'
              : 'absolute top-0 right-2 bottom-0 z-30 rounded-panel shadow-lg'
            : 'relative overflow-hidden',
          !visible && 'pointer-events-none',
        )}
      >
        <div
          className={cn(
            'absolute inset-y-0 right-0 overflow-hidden bg-canvas',
            !page && 'rounded-panel ring-[0.5px] ring-inset ring-line',
          )}
          style={{ width }}
        >
          <RightPanelSlot className="h-full overflow-y-auto" />
        </div>
        {visible && !page ? (
          <div
            className={cn('absolute inset-y-0', overlay ? 'left-0' : 'left-0.5')}
            style={overlay ? undefined : { width: 0 }}
          >
            <ResizeHandle
              side="left"
              label={t('shell.resizePanel')}
              value={width}
              min={RIGHT_PANEL_MIN}
              max={RIGHT_PANEL_MAX}
              onResize={(delta) => {
                setResizing(true);
                setWidth(useLayout.getState().rightPanelWidth + delta);
              }}
              onResizeEnd={() => setResizing(false)}
              onDoubleClick={() => setWidth(DEFAULT_WIDTH)}
            />
          </div>
        ) : null}
      </motion.div>
    </>
  );
}
