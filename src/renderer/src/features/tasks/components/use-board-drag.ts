import { animate, useMotionValue, type MotionValue } from 'motion/react';
import {
  useCallback,
  useEffect,
  useRef,
  useState,
  type PointerEvent as ReactPointerEvent,
  type RefObject,
} from 'react';
import { duration, ease } from '@/design-system/tokens';

export interface DragState {
  taskId: string;
  width: number;
  height: number;
  /** Column (state id) under the pointer, if any. */
  overStatus: string | null;
  /** Card the placeholder sits before; null = end of the column. */
  beforeId: string | null;
  /** True while the lifted card glides into its slot after release. */
  settling: boolean;
}

interface Pending {
  taskId: string;
  pointerId: number;
  startX: number;
  startY: number;
  offsetX: number;
  offsetY: number;
  width: number;
  height: number;
  status: string;
  nextId: string | null;
}

export interface BoardDrag {
  drag: DragState | null;
  x: MotionValue<number>;
  y: MotionValue<number>;
  registerColumn: (status: string) => (element: HTMLElement | null) => void;
  startPointer: (taskId: string, status: string) => (event: ReactPointerEvent<HTMLElement>) => void;
  /** True during and right after a drag, so the card's click doesn't open it. */
  consumeClick: () => boolean;
}

const THRESHOLD = 5;
const EDGE = 56;

/** Finds the column under the pointer and the card the drop slot should precede. */
function hitTest(
  columns: Map<string, HTMLElement>,
  x: number,
  y: number,
  draggedId: string,
): { overStatus: string | null; beforeId: string | null } {
  for (const [status, element] of columns) {
    const rect = element.getBoundingClientRect();
    if (x < rect.left || x > rect.right) continue;
    const cards = element.querySelectorAll<HTMLElement>('[data-task-card]');
    for (const card of cards) {
      if (card.dataset.taskId === draggedId) continue;
      const box = card.getBoundingClientRect();
      if (y < box.top + box.height / 2)
        return { overStatus: status, beforeId: card.dataset.taskId! };
    }
    return { overStatus: status, beforeId: null };
  }
  return { overStatus: null, beforeId: null };
}

/**
 * Pointer-driven drag and drop for the board. A card lifts after the pointer moves 5px,
 * follows it in a fixed overlay, and a placeholder marks the drop slot. Esc, a gesture that the
 * system takes away and a window that loses focus cancel.
 */
export function useBoardDrag(
  scroller: RefObject<HTMLElement | null>,
  onDrop: (taskId: string, status: string, beforeId: string | null) => void,
  reduced: boolean,
): BoardDrag {
  const [drag, setDrag] = useState<DragState | null>(null);
  const x = useMotionValue(0);
  const y = useMotionValue(0);
  const pending = useRef<Pending | null>(null);
  const active = useRef(false);
  const target = useRef<{ overStatus: string | null; beforeId: string | null }>({
    overStatus: null,
    beforeId: null,
  });
  const clickBlocked = useRef(false);
  const columns = useRef(new Map<string, HTMLElement>());
  const dropRef = useRef(onDrop);

  useEffect(() => {
    dropRef.current = onDrop;
  }, [onDrop]);

  const registerColumn = useCallback(
    (status: string) => (element: HTMLElement | null) => {
      if (element) columns.current.set(status, element);
      else columns.current.delete(status);
    },
    [],
  );

  const startPointer = useCallback(
    (taskId: string, status: string) => (event: ReactPointerEvent<HTMLElement>) => {
      if (event.button !== 0 || active.current) return;
      // A new press: the click of an earlier drag that ended without a release is over.
      clickBlocked.current = false;
      if ((event.target as HTMLElement).closest('[data-no-drag]')) return;
      const rect = event.currentTarget.getBoundingClientRect();
      const next =
        event.currentTarget.parentElement?.nextElementSibling?.querySelector<HTMLElement>(
          '[data-task-card]',
        );
      pending.current = {
        taskId,
        pointerId: event.pointerId,
        startX: event.clientX,
        startY: event.clientY,
        offsetX: event.clientX - rect.left,
        offsetY: event.clientY - rect.top,
        width: rect.width,
        height: rect.height,
        status,
        nextId: next?.dataset.taskId ?? null,
      };
    },
    [],
  );

  useEffect(() => {
    const finish = () => {
      pending.current = null;
      active.current = false;
      document.body.style.removeProperty('cursor');
      document.body.style.removeProperty('user-select');
    };

    const onMove = (event: PointerEvent) => {
      const p = pending.current;
      if (!p || event.pointerId !== p.pointerId) return;
      if (!active.current) {
        if (Math.hypot(event.clientX - p.startX, event.clientY - p.startY) < THRESHOLD) return;
        active.current = true;
        clickBlocked.current = true;
        document.body.style.cursor = 'grabbing';
        document.body.style.userSelect = 'none';
        target.current = { overStatus: p.status, beforeId: p.nextId };
        setDrag({
          taskId: p.taskId,
          width: p.width,
          height: p.height,
          overStatus: p.status,
          beforeId: p.nextId,
          settling: false,
        });
      }
      x.set(event.clientX - p.offsetX);
      y.set(event.clientY - p.offsetY);

      const board = scroller.current;
      if (board) {
        const rect = board.getBoundingClientRect();
        if (event.clientX > rect.right - EDGE) board.scrollLeft += 12;
        else if (event.clientX < rect.left + EDGE) board.scrollLeft -= 12;
      }

      const hit = hitTest(columns.current, event.clientX, event.clientY, p.taskId);
      if (
        hit.overStatus !== target.current.overStatus ||
        hit.beforeId !== target.current.beforeId
      ) {
        target.current = hit;
        setDrag((current) => (current ? { ...current, ...hit } : current));
      }
    };

    // Nobody released the card, so it goes back to where it was.
    const cancel = () => {
      const lifted = active.current;
      finish();
      if (lifted) setDrag(null);
    };
    const onCancel = (event: PointerEvent) => {
      if (event.pointerId === pending.current?.pointerId) cancel();
    };

    const onUp = (event: PointerEvent) => {
      // The click that follows this pointerup belongs to the drag, not to the card.
      if (clickBlocked.current)
        window.setTimeout(() => {
          clickBlocked.current = false;
        }, 0);
      const p = pending.current;
      if (!p || event.pointerId !== p.pointerId) return;
      if (!active.current) {
        finish();
        return;
      }
      const { overStatus, beforeId } = target.current;
      finish();
      if (!overStatus) {
        setDrag(null);
        return;
      }
      const slot = columns.current
        .get(overStatus)
        ?.querySelector<HTMLElement>('[data-drop-placeholder]')
        ?.getBoundingClientRect();
      const commit = () => {
        setDrag(null);
        dropRef.current(p.taskId, overStatus, beforeId);
      };
      if (!slot || reduced) {
        commit();
        return;
      }
      setDrag((current) => (current ? { ...current, settling: true } : current));
      const transition = { duration: duration.base, ease: ease.out };
      void animate(x, slot.left, transition);
      void animate(y, slot.top, transition).then(commit);
    };

    const onKey = (event: KeyboardEvent) => {
      if (event.key !== 'Escape' || !active.current) return;
      event.preventDefault();
      cancel();
    };

    window.addEventListener('pointermove', onMove);
    window.addEventListener('pointerup', onUp);
    window.addEventListener('pointercancel', onCancel);
    // Away from the window the release goes to another app: the drag would hang on the pointer and
    // the next click would drop the card.
    window.addEventListener('blur', cancel);
    window.addEventListener('keydown', onKey, true);
    return () => {
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('pointerup', onUp);
      window.removeEventListener('pointercancel', onCancel);
      window.removeEventListener('blur', cancel);
      window.removeEventListener('keydown', onKey, true);
      finish();
    };
  }, [scroller, x, y, reduced]);

  const consumeClick = useCallback(() => clickBlocked.current, []);

  return { drag, x, y, registerColumn, startPointer, consumeClick };
}
