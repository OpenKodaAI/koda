import { useRef } from 'react';
import { moved, stepTarget } from '../lib/reorder';

/**
 * Steps with the arrow keys (R5403). A key can be pressed again before the answer to the last press
 * is on the screen, so each step counts from the order that the steps before it make, and the
 * commands go one after the other.
 */
export function useSteps(
  ids: string[],
  move: (id: string, beforeId: string | null) => Promise<void>,
): (id: string, direction: -1 | 1) => void {
  const ahead = useRef<{ ids: string[]; open: number; last: Promise<void> } | null>(null);
  return (id, direction) => {
    const before = ahead.current ?? { ids, open: 0, last: Promise.resolve() };
    const beforeId = stepTarget(before.ids, id, direction);
    if (beforeId === undefined) return;
    const last = before.last
      .then(() => move(id, beforeId))
      .finally(() => {
        // The screen has the order of the Core from here on, also after a refusal.
        if (ahead.current && --ahead.current.open === 0) ahead.current = null;
      });
    ahead.current = { ids: moved(before.ids, id, beforeId), open: before.open + 1, last };
  };
}
