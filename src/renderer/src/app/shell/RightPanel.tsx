import { motion } from 'motion/react';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { ResizeHandle } from '@/design-system/primitives';
import { duration, ease } from '@/design-system/tokens';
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
import { useWindowWidth } from './use-window-width';

const DEFAULT_WIDTH = 360;
const GAP = 4;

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
  // A phone has no room for the width that somebody chose at a desk.
  const width = Math.min(
    useLayout((state) => state.rightPanelWidth),
    windowWidth - 24,
  );
  const setWidth = useLayout((state) => state.setRightPanelWidth);
  const setOpen = useLayout((state) => state.setRightPanelOpen);
  const [resizing, setResizing] = useState(false);
  const visible = has && open;
  const transition = { duration: reduced || resizing ? 0 : duration.slow, ease: ease.out };

  return (
    <>
      {overlay ? (
        <motion.button
          type="button"
          tabIndex={-1}
          aria-label={t('shell.toggleRightPanel')}
          initial={false}
          animate={{ opacity: visible ? 0.5 : 0 }}
          transition={transition}
          onClick={() => setOpen(false)}
          className={cn(
            'absolute inset-0 z-20 cursor-default rounded-xl bg-scrim',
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
            ? 'absolute top-0 right-1 bottom-0 z-30 rounded-xl shadow-lg'
            : 'relative overflow-hidden',
          !visible && 'pointer-events-none',
        )}
      >
        <div
          className="absolute inset-y-0 right-0 overflow-hidden rounded-xl border border-line bg-canvas"
          style={{ width }}
        >
          <RightPanelSlot className="h-full overflow-y-auto" />
        </div>
        {visible ? (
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
