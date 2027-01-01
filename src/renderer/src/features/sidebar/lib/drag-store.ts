import { create } from 'zustand';

export type DragSource = { type: 'row'; key: string } | { type: 'section'; id: string };

/** Insertion point: before row `index` of a section, or before section `index`. */
export type DropTarget =
  { type: 'row'; sectionId: string; index: number } | { type: 'section'; index: number };

interface DragState {
  source: DragSource | null;
  target: DropTarget | null;
  start: (source: DragSource) => void;
  over: (target: DropTarget | null) => void;
  end: () => void;
}

/** Transient drag-and-drop state shared by rows and section headers. */
export const useSidebarDrag = create<DragState>()((set, get) => ({
  source: null,
  target: null,
  start: (source) => set({ source, target: null }),
  over: (target) => {
    const current = get().target;
    if (
      current?.type === target?.type &&
      current?.index === target?.index &&
      (current?.type !== 'row' || target?.type !== 'row' || current.sectionId === target.sectionId)
    ) {
      return;
    }
    set({ target });
  },
  end: () => set({ source: null, target: null }),
}));

/** True when the pointer is in the lower half of the element. */
export function inLowerHalf(event: { clientY: number; currentTarget: Element }): boolean {
  const rect = event.currentTarget.getBoundingClientRect();
  return event.clientY > rect.top + rect.height / 2;
}
