import * as z from 'zod';
import type { ToolDefinitionView } from '@koda/contracts/entities/tool';
import { ToolGroupSchema, ToolOriginSchema, type ToolClass } from '@koda/contracts/entities/tool';
import type { Db } from '../../db';
import type { ToolCoveredWrites, ToolPermission, ToolPermissionRow } from '../ports';
import { effectiveClasses, parseClassList } from './effective';
import type { AnyToolSpec } from './spec';

/** `tool_definitions` rows (L08 §2.1) as the registry reads them, overlay applied. */

export const DefinitionRowSchema = z.object({
  name: z.string(),
  origin: ToolOriginSchema,
  origin_ref: z.string().nullable(),
  group_key: ToolGroupSchema,
  description: z.string(),
  input_schema: z.string(),
  classes: z.string(),
  dynamic_classes: z.number(),
  classes_override: z.string().nullable(),
  taints: z.number(),
  deferred_default: z.number(),
  deferred_override: z.number().nullable(),
  timeout_ms: z.number(),
  enabled: z.number(),
  token_estimate: z.number(),
  definition_hash: z.string(),
});
export type DefinitionRow = z.infer<typeof DefinitionRowSchema>;

export function readRow(db: Db, name: string): DefinitionRow | undefined {
  const raw: unknown = db.conn.prepare('select * from tool_definitions where name = ?').get(name);
  return raw === undefined ? undefined : DefinitionRowSchema.parse(raw);
}

const DefinitionRows = z.array(DefinitionRowSchema);

const columns = Object.keys(DefinitionRowSchema.shape).join(',');
export function readRows(db: Db): DefinitionRow[] {
  const raw = db.conn.prepare(`select ${columns} from tool_definitions order by name`).all();
  return DefinitionRows.parse(raw);
}

export function permissionValues(row: ToolPermissionRow, read: ToolPermission | null) {
  if (read === null) return { enabled: false, override: parseClassList(row.classes_override) };
  return { enabled: read.enabled === 1, override: parseClassList(read.classesOverride) };
}

/**
 * The row's covered values as decisions use them: M's verified read when composed (overlay, MAC
 * and version, adv-m3 tools #2), else L03's not-yet-merged narrowing overlay applied.
 */
export function coveredValues(row: ToolPermissionRow, covered: ToolCoveredWrites) {
  if (covered.effective) return permissionValues(row, covered.effective(row));
  const overlay = covered.overlay(row.name);
  const enabled = overlay?.enabled !== undefined ? overlay.enabled === '1' : row.enabled === 1;
  const stored = parseClassList(row.classes_override);
  const narrowed = parseClassList(overlay?.classesOverride);
  const override = narrowed ? [...new Set([...(stored ?? []), ...narrowed])] : stored;
  return { enabled: enabled && row.enabled === 1, override };
}

/** Native declarations come from code. Dynamic definitions use the approved source. */
export function declaredOf(row: DefinitionRow, spec: AnyToolSpec | undefined): ToolClass[] {
  if (spec && row.origin === 'native') {
    return typeof spec.classes === 'function' ? [...(spec.listedClasses ?? [])] : [...spec.classes];
  }
  return [];
}

export function isDeferrableRow(row: DefinitionRow, alwaysLoaded: ReadonlySet<string>): boolean {
  if (row.deferred_override !== null) return row.deferred_override === 1;
  return row.deferred_default === 1 || !alwaysLoaded.has(row.group_key);
}

export function toView(
  row: DefinitionRow,
  spec: AnyToolSpec | undefined,
  covered: ToolCoveredWrites,
  alwaysLoaded: ReadonlySet<string>,
): ToolDefinitionView {
  const { enabled, override } = coveredValues(row, covered);
  const declared = declaredOf(row, spec);
  return {
    name: row.name,
    titleKey: spec?.view.labelKey ?? 'tool.label.used',
    description: row.description,
    origin: row.origin,
    originRef: row.origin_ref,
    group: row.group_key,
    classes: parseClassList(row.classes) ?? [],
    effectiveClasses: effectiveClasses({ origin: row.origin, declared, override }),
    dynamicClasses: row.dynamic_classes === 1,
    taints: spec ? spec.taints !== false : row.origin !== 'native' || row.taints === 1,
    deferred: isDeferrableRow(row, alwaysLoaded),
    enabled,
    tokenEstimate: row.token_estimate,
  };
}
