import { useEffect, useLayoutEffect, useRef, type KeyboardEvent, type RefObject } from 'react';
import {
  deleteToken,
  normalizeSelection,
  stepPosition,
  typeBesideToken,
  type TextEdit,
  type TokenRange,
} from '../lib/prompt-tokens';

/** Puts a caret or selection that cuts a token back on token edges. */
function normalizeField(element: HTMLTextAreaElement | null, ranges: TokenRange[]) {
  if (!element || ranges.length === 0) return;
  const { selectionStart: start, selectionEnd: end, selectionDirection } = element;
  const next = normalizeSelection(ranges, { start, end });
  if (next.start !== start || next.end !== end) {
    element.setSelectionRange(next.start, next.end, selectionDirection);
  }
}

/**
 * Makes mentions, skills and variables behave as single characters in a textarea: arrows step
 * over them, a click inside one puts the caret at its nearest edge, a selection that cuts one
 * grows to cover it, Backspace/Delete remove it whole and typing never lands inside it.
 */
export function useAtomicTokens(
  area: RefObject<HTMLTextAreaElement | null>,
  value: string,
  ranges: TokenRange[],
  apply: (next: TextEdit) => void,
) {
  // While the pointer is down the person is still choosing; fix the selection when they let go.
  const pointerDown = useRef(false);
  // Native listeners outlive renders, so they read the latest ranges from here.
  const latest = useRef(ranges);
  useLayoutEffect(() => {
    latest.current = ranges;
  }, [ranges]);

  // React's onSelect misses some changes (e.g. the end of a drag), so listen to the native ones.
  useEffect(() => {
    const element = area.current;
    const run = () => {
      if (!pointerDown.current) normalizeField(element, latest.current);
    };
    const onDocumentChange = () => {
      if (document.activeElement === element) run();
    };
    const release = () => {
      if (!pointerDown.current) return;
      pointerDown.current = false;
      // Let the browser settle the selection made by this click or drag first.
      requestAnimationFrame(run);
    };
    element?.addEventListener('select', run);
    document.addEventListener('selectionchange', onDocumentChange);
    window.addEventListener('pointerup', release);
    window.addEventListener('pointercancel', release);
    return () => {
      element?.removeEventListener('select', run);
      document.removeEventListener('selectionchange', onDocumentChange);
      window.removeEventListener('pointerup', release);
      window.removeEventListener('pointercancel', release);
    };
  }, [area]);

  /** Returns true when the key was handled here. */
  const onKeyDown = (event: KeyboardEvent<HTMLTextAreaElement>): boolean => {
    const element = event.currentTarget;
    if (ranges.length === 0 || event.nativeEvent.isComposing) return false;
    const selection = { start: element.selectionStart, end: element.selectionEnd };
    const plain = !event.altKey && !event.ctrlKey && !event.metaKey;

    if ((event.key === 'ArrowLeft' || event.key === 'ArrowRight') && plain) {
      const collapsed = selection.start === selection.end;
      // Without Shift a selection just collapses to one of its (already whole) edges.
      if (!event.shiftKey && !collapsed) return false;
      const backward = element.selectionDirection === 'backward';
      const focus = backward ? selection.start : selection.end;
      const anchor = backward ? selection.end : selection.start;
      const direction = event.key === 'ArrowLeft' ? 'left' : 'right';
      const next = stepPosition(ranges, focus, direction, value.length);
      if (Math.abs(next - focus) <= 1) return false;
      event.preventDefault();
      if (!event.shiftKey) element.setSelectionRange(next, next);
      else if (next < anchor) element.setSelectionRange(next, anchor, 'backward');
      else element.setSelectionRange(anchor, next, 'forward');
      return true;
    }

    if (event.key === 'Backspace' || event.key === 'Delete') {
      const next = deleteToken(value, ranges, selection, event.key);
      if (!next) return false;
      event.preventDefault();
      apply(next);
      return true;
    }

    if (event.key.length === 1 && plain) {
      const next = typeBesideToken(value, ranges, selection, event.key);
      if (!next) return false;
      event.preventDefault();
      apply(next);
      return true;
    }
    return false;
  };

  return {
    onKeyDown,
    onSelect: () => {
      if (!pointerDown.current) normalizeField(area.current, ranges);
    },
    onPointerDown: () => {
      pointerDown.current = true;
    },
  };
}
