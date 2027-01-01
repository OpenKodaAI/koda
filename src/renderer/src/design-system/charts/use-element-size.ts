import { useCallback, useRef, useState } from 'react';

export interface ElementSize {
  width: number;
  height: number;
}

/** Tracks an element's content size with a ResizeObserver. Attach the returned callback ref. */
export function useElementSize<T extends Element>(): [(node: T | null) => void, ElementSize] {
  const [size, setSize] = useState<ElementSize>({ width: 0, height: 0 });
  const observer = useRef<ResizeObserver | null>(null);

  const ref = useCallback((node: T | null) => {
    observer.current?.disconnect();
    observer.current = null;
    if (!node) return;
    const measure = (width: number, height: number) =>
      setSize((prev) =>
        prev.width === width && prev.height === height ? prev : { width, height },
      );
    const rect = node.getBoundingClientRect();
    measure(Math.round(rect.width), Math.round(rect.height));
    observer.current = new ResizeObserver(([entry]) => {
      if (!entry) return;
      measure(Math.round(entry.contentRect.width), Math.round(entry.contentRect.height));
    });
    observer.current.observe(node);
  }, []);

  return [ref, size];
}
