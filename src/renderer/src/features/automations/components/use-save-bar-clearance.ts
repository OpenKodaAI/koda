import { useLayoutEffect, type RefObject } from 'react';

/** Room the floating Save bar takes at the bottom of the view: its height, offset and a gap. */
const CLEARANCE_REM = 5.5;

function scrollParent(element: HTMLElement | null): HTMLElement | null {
  for (let node = element?.parentElement; node; node = node.parentElement) {
    if (/(auto|scroll)/.test(getComputedStyle(node).overflowY)) return node;
  }
  return null;
}

const isField = (node: Element | null): node is HTMLTextAreaElement | HTMLInputElement =>
  node instanceof HTMLTextAreaElement || node instanceof HTMLInputElement;

/**
 * While the sticky Save bar is shown, keeps the field being edited (e.g. the end of the
 * instructions) above it: the scroll container reserves the bar's room as scroll padding, so
 * the caret and focused fields are revealed above the bar, and typing scrolls the field clear.
 */
export function useSaveBarClearance(root: RefObject<HTMLElement | null>, active: boolean) {
  useLayoutEffect(() => {
    const form = root.current;
    const scroller = scrollParent(form);
    if (!active || !form || !scroller) return;
    const rem = parseFloat(getComputedStyle(document.documentElement).fontSize) || 16;
    const clearance = CLEARANCE_REM * rem;
    const previous = scroller.style.scrollPaddingBottom;
    scroller.style.scrollPaddingBottom = `${clearance}px`;

    const keepClear = () => {
      const field = document.activeElement;
      if (!isField(field) || !form.contains(field)) return;
      // The field's own frame (e.g. the instructions toolbar) counts as part of it.
      const box = (field.parentElement ?? field).getBoundingClientRect();
      const view = scroller.getBoundingClientRect();
      const limit = view.bottom - clearance;
      if (box.bottom <= limit) return;
      // Never push the top of the field out of view to show its end.
      const delta = Math.min(box.bottom - limit, Math.max(0, box.top - view.top));
      if (delta > 0) scroller.scrollTop += delta;
    };

    // After the edit has rendered (an auto-growing field gets taller first).
    let frame = 0;
    const later = () => {
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(keepClear);
    };
    keepClear();
    form.addEventListener('input', later);
    form.addEventListener('focusin', later);
    return () => {
      cancelAnimationFrame(frame);
      form.removeEventListener('input', later);
      form.removeEventListener('focusin', later);
      scroller.style.scrollPaddingBottom = previous;
    };
  }, [root, active]);
}
