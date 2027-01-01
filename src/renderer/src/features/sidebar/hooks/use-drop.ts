import type { DragEvent } from 'react';
import { inLowerHalf, useSidebarDrag } from '../lib/drag-store';
import { acceptsKey } from '../lib/sidebar-model';
import { useSidebarStore } from '../lib/sidebar-store';
import type { SidebarSectionState } from '../lib/sidebar-model';

/** Applies the current drop target, if any, and clears the drag. */
export function commitDrop() {
  const { source, target, end } = useSidebarDrag.getState();
  const store = useSidebarStore.getState();
  if (source?.type === 'row' && target?.type === 'row') {
    store.moveItem(source.key, target.sectionId, target.index);
    store.setSectionCollapsed(target.sectionId, false);
  } else if (source?.type === 'section' && target?.type === 'section') {
    store.moveSection(source.id, target.index);
  }
  end();
}

/** Drag-over / drop handlers for row `index` of `section`. */
export function useRowDrop(section: SidebarSectionState, index: number) {
  const over = useSidebarDrag((state) => state.over);
  const lineAt = useSidebarDrag((state) =>
    state.target?.type === 'row' && state.target.sectionId === section.id
      ? state.target.index
      : null,
  );

  const onDragOver = (event: DragEvent<HTMLElement>) => {
    const source = useSidebarDrag.getState().source;
    if (source?.type !== 'row' || !acceptsKey(section, source.key)) return;
    event.preventDefault();
    event.stopPropagation();
    event.dataTransfer.dropEffect = 'move';
    const manual = !section.sort || section.sort === 'manual';
    const at = manual ? index + (inLowerHalf(event) ? 1 : 0) : section.items.length;
    over({ type: 'row', sectionId: section.id, index: at });
  };

  const onDrop = (event: DragEvent<HTMLElement>) => {
    event.preventDefault();
    event.stopPropagation();
    commitDrop();
  };

  return {
    onDragOver,
    onDrop,
    lineBefore: lineAt === index,
    lineAfter: lineAt === index + 1,
  };
}
