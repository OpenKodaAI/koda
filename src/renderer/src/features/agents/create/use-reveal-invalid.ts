import { useCallback, useEffect, useRef, type RefObject } from 'react';
import { useReducedMotion } from '@/shared/preferences';

/** Room kept above the field so its label stays in view. */
const LABEL_ROOM = 48;
/** Room kept under the error message. */
const BELOW = 16;
/** A step that is still sliding in may need a few frames before its fields exist. */
const MAX_FRAMES = 40;

export interface RevealRefs {
  /** Where the step's fields are. */
  root: RefObject<HTMLElement | null>;
  /** The scrolling container. */
  viewport: RefObject<HTMLElement | null>;
  /** A sticky bar over the bottom of the viewport (the wizard's Back / Next row). */
  footer?: RefObject<HTMLElement | null>;
}

/**
 * After a failed "Next": scrolls the first invalid field into view — its label above, its error
 * message below and clear of the sticky footer — and focuses it.
 */
export function useRevealInvalid({ root, viewport, footer }: RevealRefs): () => void {
  const reduced = useReducedMotion();
  const frame = useRef<number | undefined>(undefined);
  useEffect(() => () => cancelAnimationFrame(frame.current ?? 0), []);

  return useCallback(() => {
    let tries = 0;
    const attempt = () => {
      const control = root.current?.querySelector<HTMLElement>('[aria-invalid="true"]');
      const scroller = viewport.current;
      if (!control || !scroller) {
        tries += 1;
        if (tries < MAX_FRAMES) frame.current = requestAnimationFrame(attempt);
        return;
      }
      const messageId = control.getAttribute('aria-describedby')?.split(' ')[0];
      const message = messageId ? document.getElementById(messageId) : null;
      const view = scroller.getBoundingClientRect();
      const visibleBottom = view.bottom - (footer?.current?.offsetHeight ?? 0);
      const top = control.getBoundingClientRect().top - LABEL_ROOM;
      const bottom = (message ?? control).getBoundingClientRect().bottom + BELOW;
      // Scroll so the message clears the footer, but never past the label.
      let delta = 0;
      if (top < view.top) delta = top - view.top;
      else if (bottom > visibleBottom) delta = Math.min(bottom - visibleBottom, top - view.top);
      if (delta !== 0) scroller.scrollBy({ top: delta, behavior: reduced ? 'auto' : 'smooth' });
      control.focus({ preventScroll: true });
    };
    cancelAnimationFrame(frame.current ?? 0);
    frame.current = requestAnimationFrame(attempt);
  }, [root, viewport, footer, reduced]);
}
