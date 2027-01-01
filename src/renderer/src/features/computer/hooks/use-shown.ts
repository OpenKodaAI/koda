import { useEffect, type RefObject } from 'react';

/** Brings what the person just opened into view, at the bottom of a conversation above all. */
export function useShown(ref: RefObject<Element | null>): void {
  useEffect(() => {
    ref.current?.scrollIntoView?.({ block: 'nearest' });
  }, [ref]);
}
