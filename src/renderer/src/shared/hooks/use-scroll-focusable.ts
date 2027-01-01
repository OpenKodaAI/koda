import { useCallback, useEffect, useState } from 'react';

/** True when the element's content overflows its box on either axis. */
export function overflows(element: HTMLElement): boolean {
  return element.scrollWidth > element.clientWidth || element.scrollHeight > element.clientHeight;
}

const focusable =
  'a[href], button:not([disabled]), input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])';

/** True when keyboard users need the container itself as a tab stop to scroll it. */
export function needsTabStop(element: HTMLElement): boolean {
  return overflows(element) && !element.querySelector(focusable);
}

/**
 * Makes a scroll container keyboard-reachable only while it actually scrolls and holds
 * nothing focusable of its own (WCAG 2.1.1).
 * Returns a callback ref for the scrolling element and the `tabIndex` to give it, so regions
 * that fit their content don't add an empty tab stop.
 *
 *   const [ref, tabIndex] = useScrollFocusable<HTMLDivElement>();
 *   <div ref={ref} tabIndex={tabIndex} className="overflow-x-auto …">
 */
export function useScrollFocusable<T extends HTMLElement>(): [
  (element: T | null) => void,
  0 | undefined,
] {
  const [element, setElement] = useState<T | null>(null);
  const [scrollable, setScrollable] = useState(false);
  const ref = useCallback((node: T | null) => setElement(node), []);

  useEffect(() => {
    if (!element) return;
    const update = () => setScrollable(needsTabStop(element));
    update();
    if (typeof ResizeObserver === 'undefined') return;
    const observer = new ResizeObserver(update);
    observer.observe(element);
    for (const child of Array.from(element.children)) observer.observe(child);
    return () => observer.disconnect();
  }, [element]);

  return [ref, scrollable ? 0 : undefined];
}
