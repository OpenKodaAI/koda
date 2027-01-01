import * as z from 'zod';
import { TOOL_CLASSES, ToolClassSchema, type ToolClass } from '@koda/contracts/entities/tool';

/**
 * `effectiveClasses(def, input)` (L08 §5.3 step 3; core5#2): the one function the decision,
 * `tools.list.effectiveClasses` and exposure call. Declared classes of a native tool, and every
 * class a non-native tool got from a declaration, can only be added to; an override's removal is
 * honoured only for default-derived classes of `mcp`/`integration` tools.
 */

const ClassListSchema = z.array(ToolClassSchema).max(9);

/** Parses a stored JSON class list; anything malformed reads as `null` (no override). */
export function parseClassList(raw: string | null | undefined): ToolClass[] | null {
  if (raw === null || raw === undefined) return null;
  try {
    const parsed = ClassListSchema.safeParse(JSON.parse(raw));
    return parsed.success ? parsed.data : null;
  } catch {
    return null;
  }
}

export interface ClassSource {
  origin: 'native' | 'mcp' | 'integration' | 'runtime';
  /** Classes from code, a catalogue or annotations: never removable. */
  declared: readonly ToolClass[];
  /** Transport defaults of an MCP server (`network` remote, `execute` stdio): removable. */
  defaults?: readonly ToolClass[];
  override: readonly ToolClass[] | null;
}

/** Sorted in the catalogue order of L00 §4.9 so equal sets compare equal. */
export function sortClasses(classes: Iterable<ToolClass>): ToolClass[] {
  const set = new Set(classes);
  return TOOL_CLASSES.filter((c) => set.has(c));
}

export function effectiveClasses(source: ClassSource): ToolClass[] {
  const declared = new Set(source.declared);
  if (source.override === null) return sortClasses([...declared, ...(source.defaults ?? [])]);
  const result = new Set<ToolClass>([...declared, ...source.override]);
  if (source.origin === 'mcp' || source.origin === 'integration') {
    // Defaults survive only when the override keeps them; declarations always survive.
    for (const d of source.defaults ?? []) if (source.override.includes(d)) result.add(d);
  } else {
    for (const d of source.defaults ?? []) result.add(d);
  }
  return sortClasses(result);
}

/** True when `next` removes a class `current` has (a widening: fewer classes ask less). */
export function removesClasses(current: readonly ToolClass[], next: readonly ToolClass[]): boolean {
  return current.some((c) => !next.includes(c));
}
