import { startTransition, useEffect, useState } from 'react';

/** Rows that join in one idle moment. */
const STEP = 12;

/**
 * How many rows of a long list are drawn (L27 B5, R5685): `first` at once, which have to fill the
 * view, and the others in the idle moments right after. Then all of them stay in the document, so the
 * keyboard, a screen reader, the search in the page and a drag find each one.
 */
export function useFirstRows(total: number, first: number): number {
  const [drawn, setDrawn] = useState(first);
  // Where nobody tells about idle moments, everything is drawn at once.
  const all = drawn >= total || typeof requestIdleCallback !== 'function';
  useEffect(() => {
    if (all) return;
    const id = requestIdleCallback(() => startTransition(() => setDrawn((n) => n + STEP)), {
      timeout: 500,
    });
    return () => cancelIdleCallback(id);
  }, [all, drawn]);
  return all ? total : drawn;
}
