import type { MemoryEntry } from '@/domain';

export type MemoryKind = MemoryEntry['kind'];
export const memoryKinds: MemoryKind[] = ['fact', 'preference', 'project', 'feedback'];

export interface MemoryFilter {
  query: string;
  kind: MemoryKind | 'all';
}

/**
 * Filters memory by kind and a case-insensitive query over title and content.
 * Pinned entries come first, then the most recently updated.
 */
export function filterMemory(entries: MemoryEntry[], filter: MemoryFilter): MemoryEntry[] {
  const query = filter.query.trim().toLowerCase();
  return entries
    .filter((entry) => filter.kind === 'all' || entry.kind === filter.kind)
    .filter(
      (entry) =>
        !query ||
        entry.title.toLowerCase().includes(query) ||
        entry.content.toLowerCase().includes(query),
    )
    .sort((a, b) => {
      if (Boolean(a.pinned) !== Boolean(b.pinned)) return a.pinned ? -1 : 1;
      return b.updatedAt.localeCompare(a.updatedAt);
    });
}

/** Entry count per kind, for the filter pills. */
export function countByKind(entries: MemoryEntry[]): Record<MemoryKind | 'all', number> {
  const counts = { all: entries.length, fact: 0, preference: 0, project: 0, feedback: 0 };
  for (const entry of entries) counts[entry.kind] += 1;
  return counts;
}
