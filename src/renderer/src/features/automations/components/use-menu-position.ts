import { useLayoutEffect, useRef, useState, type DependencyList, type RefObject } from 'react';

const GAP = 6;
const MENU_WIDTH = 288;
const MAX_LIST = 288;

/** The part of the window not clipped by a scrolling ancestor (a dialog body, the page). */
function visibleArea(element: HTMLElement): { top: number; bottom: number } {
  let top = 0;
  let bottom = window.innerHeight;
  for (let node = element.parentElement; node; node = node.parentElement) {
    if (!/(auto|scroll|hidden)/.test(getComputedStyle(node).overflowY)) continue;
    const rect = node.getBoundingClientRect();
    top = Math.max(top, rect.top);
    bottom = Math.min(bottom, rect.bottom);
  }
  return { top, bottom };
}

/**
 * Places the `@` menu under the line being typed, using an empty marker the highlight draws at
 * the `@`. Flips above the line when the menu would leave the window.
 */
export function useMenuPosition(
  open: boolean,
  mirror: RefObject<HTMLDivElement | null>,
  deps: DependencyList,
) {
  const markerRef = useRef<HTMLSpanElement>(null);
  const menuRef = useRef<HTMLDivElement>(null);
  const [position, setPosition] = useState({ top: 0, left: 0, above: false, listMax: MAX_LIST });

  useLayoutEffect(() => {
    const marker = markerRef.current;
    const behind = mirror.current;
    if (!open || !marker || !behind) return;
    const line = parseFloat(getComputedStyle(behind).lineHeight) || 20;
    const lineTop = marker.offsetTop - behind.scrollTop;
    const left = Math.max(0, Math.min(marker.offsetLeft - 8, behind.clientWidth - MENU_WIDTH));
    const below = lineTop + line + GAP;
    const menu = menuRef.current;
    const list = menu?.querySelector<HTMLElement>('[role="listbox"]');
    // Natural height, even if the list is currently squeezed.
    const height = menu && list ? menu.offsetHeight - list.clientHeight + list.scrollHeight : 0;
    const chrome = menu && list ? menu.offsetHeight - list.clientHeight : 0;
    const box = behind.getBoundingClientRect();
    const clip = visibleArea(behind);
    const roomBelow = clip.bottom - (box.top + below) - GAP;
    const roomAbove = box.top + lineTop - GAP - clip.top - GAP;
    const above = height > roomBelow && roomAbove > roomBelow;
    const next = {
      top: above ? lineTop - GAP : below,
      left,
      above,
      listMax: Math.max(96, Math.min(MAX_LIST, (above ? roomAbove : roomBelow) - chrome)),
    };
    setPosition((current) =>
      current.top === next.top &&
      current.left === next.left &&
      current.above === next.above &&
      current.listMax === next.listMax
        ? current
        : next,
    );
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, mirror, ...deps]);

  return { markerRef, menuRef, position };
}
