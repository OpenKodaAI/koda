import type { SidebarItemRef, SidebarSection } from '@/domain';

/** How a section orders its rows. `manual` keeps the drag order. */
export type SectionSort = 'manual' | 'recent' | 'unread' | 'name';

export interface SidebarSectionState extends SidebarSection {
  sort?: SectionSort;
}

/** Stable string key for a row, used for drag and drop and per-row flags. */
export function refKey(ref: SidebarItemRef): string {
  switch (ref.kind) {
    case 'conversation':
      return `conversation:${ref.conversationId}`;
    case 'agent':
      return `agent:${ref.agentId}`;
    case 'repo':
      return `repo:${ref.repoId}`;
  }
}

/** Whether a section accepts a row of this kind (projects only hold repos and vice versa). */
export function canDrop(section: SidebarSection, ref: SidebarItemRef): boolean {
  if (section.kind === 'custom') return true;
  if (section.kind === 'projects') return ref.kind === 'repo';
  return ref.kind !== 'repo';
}

/** `canDrop` for a dragged row known only by its key. */
export function acceptsKey(section: SidebarSection, key: string): boolean {
  if (section.kind === 'custom') return true;
  const isRepo = key.startsWith('repo:');
  return section.kind === 'projects' ? isRepo : !isRepo;
}

const clamp = (value: number, min: number, max: number) => Math.min(max, Math.max(min, value));

/** Moves a section to `toIndex` (index in the list before the move, like an insertion point). */
export function moveSection<T extends { id: string }>(
  sections: T[],
  id: string,
  toIndex: number,
): T[] {
  const from = sections.findIndex((section) => section.id === id);
  if (from < 0) return sections;
  const target = clamp(from < toIndex ? toIndex - 1 : toIndex, 0, sections.length - 1);
  if (target === from) return sections;
  const next = [...sections];
  const [moved] = next.splice(from, 1);
  next.splice(target, 0, moved!);
  return next;
}

/**
 * Moves the row `key` to `toIndex` inside `toSectionId` (an insertion point in the target's
 * current list). Rows the target does not accept stay where they are.
 */
export function moveItem<T extends SidebarSection>(
  sections: T[],
  key: string,
  toSectionId: string,
  toIndex: number,
): T[] {
  const fromSection = sections.find((section) => section.items.some((i) => refKey(i) === key));
  const toSection = sections.find((section) => section.id === toSectionId);
  if (!fromSection || !toSection) return sections;
  const fromIndex = fromSection.items.findIndex((item) => refKey(item) === key);
  const ref = fromSection.items[fromIndex]!;
  if (!canDrop(toSection, ref)) return sections;

  const same = fromSection.id === toSection.id;
  let target = same && fromIndex < toIndex ? toIndex - 1 : toIndex;
  if (same && target === fromIndex) return sections;

  return sections.map((section) => {
    if (section.id !== fromSection.id && section.id !== toSection.id) return section;
    let items = section.items;
    if (section.id === fromSection.id) items = items.filter((item) => refKey(item) !== key);
    if (section.id === toSection.id) {
      target = clamp(target, 0, items.length);
      items = [...items.slice(0, target), ref, ...items.slice(target)];
    }
    return { ...section, items };
  });
}

/** Removes a row from whichever section holds it. */
export function removeItem<T extends SidebarSection>(sections: T[], key: string): T[] {
  return sections.map((section) =>
    section.items.some((item) => refKey(item) === key)
      ? { ...section, items: section.items.filter((item) => refKey(item) !== key) }
      : section,
  );
}

export interface SortableRow {
  key: string;
  title: string;
  unread: number;
  /** ISO date, or undefined for rows without activity. */
  updatedAt?: string;
  pinned?: boolean;
}

/** Applies a section's sort. Pinned rows always lead; `manual` keeps the given order. */
export function sortRows<T extends SortableRow>(rows: T[], sort: SectionSort = 'manual'): T[] {
  const time = (row: T) => (row.updatedAt ? Date.parse(row.updatedAt) : 0);
  const compare = (a: T, b: T): number => {
    switch (sort) {
      case 'recent':
        return time(b) - time(a);
      case 'unread':
        return Number(b.unread > 0) - Number(a.unread > 0) || time(b) - time(a);
      case 'name':
        return a.title.localeCompare(b.title);
      case 'manual':
        return 0;
    }
  };
  return rows
    .map((row, index) => ({ row, index }))
    .sort(
      (a, b) =>
        Number(Boolean(b.row.pinned)) - Number(Boolean(a.row.pinned)) ||
        compare(a.row, b.row) ||
        a.index - b.index,
    )
    .map(({ row }) => row);
}

/** A row the lists know, with the built-in section it belongs to when the user placed it nowhere. */
export interface Placement {
  ref: SidebarItemRef;
  home: Exclude<SidebarSection['kind'], 'custom'>;
}

/**
 * Appends every row no section holds to its kind's built-in section (L30 §5.10). Returns the same
 * array when nothing changed, so callers can skip the write.
 */
export function placeMissing<T extends SidebarSection>(sections: T[], rows: Placement[]): T[] {
  const placed = new Set(sections.flatMap((section) => section.items.map(refKey)));
  const additions = new Map<string, SidebarItemRef[]>();
  for (const { ref, home } of rows) {
    const key = refKey(ref);
    if (placed.has(key)) continue;
    placed.add(key);
    additions.set(home, [...(additions.get(home) ?? []), ref]);
  }
  if (additions.size === 0) return sections;
  return sections.map((section) => {
    const extra = section.kind === 'custom' ? undefined : additions.get(section.kind);
    return extra ? { ...section, items: [...section.items, ...extra] } : section;
  });
}
