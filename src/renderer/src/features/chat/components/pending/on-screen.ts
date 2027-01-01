import { useEffect, type RefObject } from 'react';
import { create } from 'zustand';

/** Requests of the transcript that a person sees now, with their buttons. */
const useOnScreen = create<{ ids: ReadonlySet<string> }>()(() => ({ ids: new Set() }));

function mark(id: string, seen: boolean) {
  useOnScreen.setState(({ ids }) => {
    if (ids.has(id) === seen) return { ids };
    const next = new Set(ids);
    if (seen) next.add(id);
    else next.delete(id);
    return { ids: next };
  });
}

/** A request shrinks to one line when it is answered: that line stays where the person looks. */
export function keepInSight(ref: RefObject<HTMLElement | null>): void {
  requestAnimationFrame(() => ref.current?.scrollIntoView?.({ block: 'nearest' }));
}

/** A long form never fits whole: this much of it is enough to answer it. */
const ENOUGH = 200;

/**
 * Says while the answers of a request, or the line of the one that was given, are in sight.
 * `undefined` watches nothing.
 */
export function useSaysOnScreen(ref: RefObject<HTMLElement | null>, id: string | undefined): void {
  // Apart from the element: when the line takes the place of the answers, the request stays in sight.
  useEffect(() => (id === undefined ? undefined : () => mark(id, false)), [id]);
  useEffect(() => {
    const element = ref.current;
    if (!element || id === undefined || typeof IntersectionObserver === 'undefined') return;
    const observer = new IntersectionObserver(
      ([entry]) =>
        mark(
          id,
          entry !== undefined &&
            (entry.intersectionRatio >= 0.6 || entry.intersectionRect.height >= ENOUGH),
        ),
      { threshold: [0, 0.2, 0.4, 0.6, 0.8] },
    );
    observer.observe(element);
    return () => observer.disconnect();
  }, [ref, id]);
}

export const useIsOnScreen = (id: string | undefined): boolean =>
  useOnScreen(({ ids }) => id !== undefined && ids.has(id));
