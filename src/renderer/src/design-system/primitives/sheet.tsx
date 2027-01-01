import { useDragControls, type MotionProps, type PanInfo } from 'motion/react';
import type { PointerEvent } from 'react';
import { spring } from '@/design-system/tokens';
import { useNarrowWindow } from '@/shared/hooks/use-window-width';
import { useReducedMotion } from '@/shared/preferences';

/** How far or how fast a sheet is pulled until it goes. */
const FAR = 110;
const FAST = 600;

export interface Sheet {
  /** Where the sheet is and how it moves. Goes on the surface. */
  motion: MotionProps;
  className: string;
  /** What the finger holds to pull it down: the line on top and the title. */
  grip: { onPointerDown: (event: PointerEvent) => void; className: string };
}

/**
 * In a narrow window a dialog and a drawer are the same thing: a sheet that comes up from below,
 * as wide as the window, and goes when it is pulled down. Undefined in a wide window.
 */
export function useSheet(onClose: () => void): Sheet | undefined {
  const narrow = useNarrowWindow();
  const reduced = useReducedMotion();
  const controls = useDragControls();
  if (!narrow) return undefined;
  const away = reduced ? { opacity: 0 } : { y: '100%' };
  return {
    motion: {
      initial: away,
      animate: { y: 0, opacity: 1, transition: reduced ? { duration: 0 } : spring.open },
      exit: { ...away, transition: reduced ? { duration: 0 } : spring.close },
      drag: 'y',
      dragListener: false,
      dragControls: controls,
      dragConstraints: { top: 0, bottom: 0 },
      dragElastic: { top: 0, bottom: 1 },
      onDragEnd: (_event: unknown, { offset, velocity }: PanInfo) => {
        if (offset.y > FAR || velocity.y > FAST) onClose();
      },
    },
    className:
      'fixed inset-x-0 top-auto bottom-(--keyboard-height,0px) m-0 flex h-auto max-h-[calc(92dvh-var(--keyboard-height,0px))] w-full max-w-none flex-col rounded-t-3xl rounded-b-none pb-[env(safe-area-inset-bottom)]',
    grip: { onPointerDown: (event) => controls.start(event), className: 'touch-none' },
  };
}

/** The short line that says: this can be pulled. */
export function SheetHandle() {
  return <span aria-hidden className="mx-auto mt-2 h-1 w-9 shrink-0 rounded-full bg-fg-faint" />;
}
