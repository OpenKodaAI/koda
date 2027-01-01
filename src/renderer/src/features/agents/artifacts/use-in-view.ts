import { useEffect, useState } from 'react';

/**
 * True once the element has come within `margin` of the viewport, and stays true. Without
 * IntersectionObserver (tests, very old runtimes) everything counts as visible.
 */
export function useInView(node: Element | null, margin = '240px'): boolean {
  const [seen, setSeen] = useState(() => typeof IntersectionObserver === 'undefined');
  useEffect(() => {
    if (seen || !node || typeof IntersectionObserver === 'undefined') return;
    const observer = new IntersectionObserver(
      (entries) => {
        if (entries.some((entry) => entry.isIntersecting)) {
          setSeen(true);
          observer.disconnect();
        }
      },
      { rootMargin: margin },
    );
    observer.observe(node);
    return () => observer.disconnect();
  }, [node, margin, seen]);
  return seen;
}
