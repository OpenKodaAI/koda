import type { MouseEvent } from 'react';
import { useTouch } from '@/shared/hooks/use-touch';

/** What a tap on a message gives the focus to, unless something in it took it. */
function focusOnTap({ currentTarget }: MouseEvent<HTMLElement>) {
  if (!currentTarget.contains(document.activeElement)) currentTarget.focus({ preventScroll: true });
}

/**
 * The props that let a finger choose a message. It cannot hover, so a tap gives the message the
 * focus, and the focus shows what can be done with it. Nothing for another pointer: there a click
 * would keep the buttons open after the mouse has left.
 */
export function useTapFocus() {
  return useTouch() ? { tabIndex: -1, onClick: focusOnTap } : {};
}
