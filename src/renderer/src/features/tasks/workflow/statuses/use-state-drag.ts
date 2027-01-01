import { useState, type KeyboardEvent, type PointerEvent, type RefObject } from 'react';
import { dropIndex, dropTarget } from '../lib/reorder';

interface DragState {
  id: string;
  startY: number;
  dy: number;
  index: number;
  /** Row midpoints (viewport y) and tops (relative to the list) when the drag started. */
  mids: number[];
  tops: number[];
  /** Bottom of the last row, for a drop after it. */
  end: number;
}

export interface StateDrag {
  /** Row being dragged and how far it has moved. */
  draggingId: string | null;
  offset: number;
  /** Where the drop indicator sits (px from the list top), or `null` when the drop changes nothing. */
  indicatorTop: number | null;
  handleProps: (id: string) => {
    onPointerDown: (event: PointerEvent<HTMLButtonElement>) => void;
    onPointerMove: (event: PointerEvent<HTMLButtonElement>) => void;
    onPointerUp: (event: PointerEvent<HTMLButtonElement>) => void;
    onPointerCancel: () => void;
    onKeyDown: (event: KeyboardEvent<HTMLButtonElement>) => void;
  };
}

/**
 * Pointer reordering for the rows of `listRef`. Drag from a row's handle; rows are found by
 * `data-row-id`. Arrow keys on the handle move the row one step (`onStep`).
 */
export function useStateDrag(
  listRef: RefObject<HTMLUListElement | null>,
  ids: string[],
  onDrop: (id: string, beforeId: string | null) => void,
  onStep: (id: string, step: -1 | 1) => void,
): StateDrag {
  const [drag, setDrag] = useState<DragState | null>(null);

  const handleProps = (id: string) => ({
    onPointerDown: (event: PointerEvent<HTMLButtonElement>) => {
      const list = listRef.current;
      if (event.button !== 0 || !list) return;
      event.preventDefault();
      event.currentTarget.setPointerCapture(event.pointerId);
      const listBox = list.getBoundingClientRect();
      const rows = [...list.querySelectorAll<HTMLElement>('[data-row-id]')].map((row) =>
        row.getBoundingClientRect(),
      );
      setDrag({
        id,
        startY: event.clientY,
        dy: 0,
        index: ids.indexOf(id),
        mids: rows.map((box) => box.top + box.height / 2),
        tops: rows.map((box) => box.top - listBox.top),
        end: (rows.at(-1)?.bottom ?? listBox.bottom) - listBox.top,
      });
    },
    onPointerMove: (event: PointerEvent<HTMLButtonElement>) => {
      if (!drag || drag.id !== id) return;
      setDrag({
        ...drag,
        dy: event.clientY - drag.startY,
        index: dropIndex(drag.mids, event.clientY),
      });
    },
    onPointerUp: (event: PointerEvent<HTMLButtonElement>) => {
      if (!drag || drag.id !== id) return;
      event.currentTarget.releasePointerCapture(event.pointerId);
      const beforeId = dropTarget(ids, id, drag.index);
      setDrag(null);
      if (beforeId !== undefined) onDrop(id, beforeId);
    },
    onPointerCancel: () => setDrag(null),
    onKeyDown: (event: KeyboardEvent<HTMLButtonElement>) => {
      if (event.key === 'Escape' && drag) {
        event.preventDefault();
        setDrag(null);
        return;
      }
      const step = event.key === 'ArrowUp' ? -1 : event.key === 'ArrowDown' ? 1 : 0;
      if (!step) return;
      event.preventDefault();
      onStep(id, step);
    },
  });

  const changes = drag ? dropTarget(ids, drag.id, drag.index) !== undefined : false;
  const indicatorTop =
    drag && changes ? (drag.index < drag.tops.length ? drag.tops[drag.index]! : drag.end) : null;

  return {
    draggingId: drag?.id ?? null,
    offset: drag?.dy ?? 0,
    indicatorTop,
    handleProps,
  };
}
