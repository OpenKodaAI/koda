import { useCallback, useEffect, useLayoutEffect, useRef, useState, type RefObject } from 'react';
import { flushSync } from 'react-dom';
import { farRows, onReveal } from '../model';

const NONE: ReadonlyMap<string, number> = new Map();

const same = (a: ReadonlyMap<string, number>, b: ReadonlyMap<string, number>) =>
  a.size === b.size && [...a].every(([key, height]) => b.get(key) === height);

/** The row that holds the keyboard or a part of the selection, or that a person changed. */
function inUse(element: Element): boolean {
  if (element.contains(document.activeElement)) return true;
  const selection = document.getSelection();
  return !!selection && !selection.isCollapsed && selection.containsNode(element, true);
}

interface RowWindow {
  /** The rows that are not drawn now, and how high they are. */
  far: ReadonlyMap<string, number>;
  /** Goes on the element of a row; it names its key in `data-row`. */
  row: (element: HTMLElement | null) => (() => void) | undefined;
  /** A person opened or changed something in the row, so it stays as it is. */
  touch: (key: string) => void;
}

/**
 * Draws only the rows near the view (L27 §5.2 B9). Each row is measured while it is drawn, and its
 * height is kept with its key, so the list never moves when a row leaves or returns.
 */
export function useRowWindow(
  keys: readonly string[],
  keyOf: (messageId: string) => string | undefined,
  viewport: RefObject<HTMLElement | null>,
  list: RefObject<HTMLElement | null>,
): RowWindow {
  const [far, setFar] = useState(NONE);
  const heights = useRef(new Map<string, number>());
  const kept = useRef(new Set<string>());
  const rows = useRef(new Map<string, HTMLElement>());
  const observer = useRef<ResizeObserver | null>(null);
  const look = useRef<() => void>(() => undefined);
  const latest = useRef({ keys, keyOf, far });
  // What was asked for last. It can be ahead of what is drawn, and the next look has to compare with it:
  // else a late answer to an old place takes away the rows of the new one.
  const asked = useRef(NONE);
  useEffect(() => {
    latest.current = { keys, keyOf, far };
  });

  const row = useCallback((element: HTMLElement | null) => {
    const key = element?.dataset['row'];
    if (!element || !key) return;
    rows.current.set(key, element);
    observer.current?.observe(element);
    return () => {
      observer.current?.unobserve(element);
      rows.current.delete(key);
    };
  }, []);

  useEffect(() => {
    const view = viewport.current;
    const rowsBox = list.current;
    if (!view || !rowsBox || typeof ResizeObserver === 'undefined') return;
    const see = () => {
      const { top, bottom } = view.getBoundingClientRect();
      const start = rowsBox.getBoundingClientRect().top;
      const now = latest.current;
      const next = farRows(
        now.keys,
        heights.current,
        { top: top - start, bottom: bottom - start },
        (key) => {
          // The last row can be growing while a person reads above it.
          if (kept.current.has(key) || key === now.keys.at(-1)) return true;
          const element = rows.current.get(key);
          return element !== undefined && inUse(element);
        },
      );
      if (same(next, asked.current)) return;
      asked.current = next;
      setFar(next);
    };
    look.current = see;
    const sizes = new ResizeObserver((entries) => {
      for (const { target, borderBoxSize } of entries) {
        const key = (target as HTMLElement).dataset['row'];
        const height = borderBoxSize[0]?.blockSize ?? 0;
        if (key && height > 0) heights.current.set(key, height);
      }
      see();
    });
    observer.current = sizes;
    sizes.observe(view);
    for (const element of rows.current.values()) sizes.observe(element);
    // In the same frame as the scroll, so a fast one does not show an empty place.
    const scrolled = () => flushSync(see);
    view.addEventListener('scroll', scrolled, { passive: true });
    return () => {
      sizes.disconnect();
      observer.current = null;
      view.removeEventListener('scroll', scrolled);
    };
  }, [list, viewport]);

  // A page of older messages is drawn whole once, because its heights are not known. The rows far
  // from the view go before the next frame, after the transcript has put its scroll position right.
  useLayoutEffect(() => {
    let left = false;
    queueMicrotask(() => {
      if (left) return;
      let found = false;
      for (const [key, element] of rows.current) {
        if (heights.current.has(key)) continue;
        const { height } = element.getBoundingClientRect();
        if (height > 0) found = !!heights.current.set(key, height);
      }
      if (found) flushSync(look.current);
    });
    return () => void (left = true);
  }, [keys]);

  const touch = useCallback((key: string) => void kept.current.add(key), []);
  useEffect(
    () =>
      onReveal((messageId) => {
        const key = latest.current.keyOf(messageId);
        if (!key || !latest.current.far.has(key)) return false;
        touch(key);
        look.current();
        return true;
      }),
    [touch],
  );

  return { far, row, touch };
}
