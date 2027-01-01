import { useEffect, useRef } from 'react';
import { useLayout } from '@/shared/layout';

export interface InboxKeyHandlers {
  onMove: (step: number) => void;
  onToggleRead: () => void;
  onOpen: () => void;
  /** Number keys 1…9 (answer a pending decision). */
  onChoose: (index: number) => void;
}

const isTyping = (target: EventTarget | null) =>
  target instanceof HTMLElement &&
  (target.isContentEditable || ['INPUT', 'TEXTAREA', 'SELECT'].includes(target.tagName));

/** Enter opens from the page itself or a focused row, not from other buttons. */
const opensOnEnter = (target: EventTarget | null) =>
  !(target instanceof HTMLButtonElement) || target.hasAttribute('data-inbox-row');

/** J/K move, E toggles read, Enter opens, 1/2 answer a decision. Ignored while typing or in ⌘K. */
export function useInboxKeys(handlers: InboxKeyHandlers): void {
  const latest = useRef(handlers);
  useEffect(() => {
    latest.current = handlers;
  });

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.defaultPrevented || event.metaKey || event.ctrlKey || event.altKey) return;
      if (isTyping(event.target) || useLayout.getState().searchOpen) return;
      if (document.querySelector('[role="dialog"]')) return;
      const key = event.key.toLowerCase();
      const run = latest.current;
      if (key === 'j' || key === 'arrowdown') run.onMove(1);
      else if (key === 'k' || key === 'arrowup') run.onMove(-1);
      else if (key === 'e') run.onToggleRead();
      else if (key === 'enter' && opensOnEnter(event.target)) run.onOpen();
      else if (/^[1-9]$/.test(key)) run.onChoose(Number(key) - 1);
      else return;
      event.preventDefault();
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, []);
}
