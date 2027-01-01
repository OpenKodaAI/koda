import { AGENT_EXTRAS_SERVED } from '@/services';

export function hasAgentCollection(items: readonly unknown[]) {
  return AGENT_EXTRAS_SERVED || items.length > 0;
}

/**
 * How many memories an agent screen may print when the Core gave no count (`counts.memory`, which
 * comes first): the length of the list, or null when that list is empty and nobody filled it. A null
 * is shown as "—" or left out, never as "0" (AGENTS.md rule 12).
 */
export function knownMemoryCount(memory: readonly unknown[]): number | null {
  return hasAgentCollection(memory) ? memory.length : null;
}

/** The text of a count that may be unknown: `format` for a known one, "—" for an unknown one. */
export function countText(count: number | null, format: (count: number) => string): string {
  return count === null ? '—' : format(count);
}
