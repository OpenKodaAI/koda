import type { ToolClass, ToolDefinitionView } from '@koda/contracts/entities/tool';
import type { DynamicToolDefinition, ToolCoveredWrites } from '../ports';
import { effectiveClasses, sortClasses } from './effective';
import { coveredValues, permissionValues, isDeferrableRow, type DefinitionRow } from './rows';

export function matches(
  row: DefinitionRow,
  def?: DynamicToolDefinition,
): def is DynamicToolDefinition {
  return (
    !!def && row.origin === def.origin && row.origin_ref === def.originRef && row.name === def.name
  );
}

export function visibleTo(view: ToolDefinitionView, visible: readonly ToolClass[]) {
  if (!view.enabled) return false;
  // A static forge action always needs its entire class set, including its send or publish flag.
  if (view.group === 'forge' && view.origin === 'native')
    return view.effectiveClasses.every((c) => visible.includes(c));
  return (
    view.effectiveClasses.length === 0 || view.effectiveClasses.some((c) => visible.includes(c))
  );
}

export function toolDescription(description: string, preview = false) {
  const limit = preview ? 200 : 1024;
  const lines = description.split('\n');
  const first = lines[0] ?? '';
  const last = lines.at(-1) ?? '';
  if (!first.startsWith('<untrusted_content '))
    return (preview ? first : description).slice(0, limit);
  if (!last.startsWith('</untrusted_content ')) return '';
  // Reserve the closing delimiter before clipping an approved description.
  const budget = limit - first.length - last.length - 2;
  if (budget <= 0) return '';
  const body = preview ? (lines[1] ?? '') : lines.slice(1, -1).join('\n');
  return [first, body.slice(0, budget), last].join(preview ? ' ' : '\n');
}

export function dynamicCandidate(row: DefinitionRow, def: DynamicToolDefinition) {
  // An unsigned override can only narrow the reviewed classes, never the stale SQL cache.
  const classes = sortClasses([...def.declared, ...def.defaults]);
  const permission = {
    name: row.name,
    origin: row.origin,
    classes: JSON.stringify(classes),
    enabled: row.enabled,
    classes_override: row.classes_override,
  };
  return { row, def, classes, permission };
}

type Candidate = ReturnType<typeof dynamicCandidate>;

export function dynamicViews(
  pending: Candidate[],
  covered: ToolCoveredWrites,
  alwaysLoaded: ReadonlySet<string>,
  views: Map<string, ToolDefinitionView>,
) {
  if (!pending.length) return;
  const reads = covered.effectiveMany?.(pending.map((entry) => entry.permission));
  // A partial vector cannot prove which tool owns any surviving permission.
  if (reads && reads.length !== pending.length) return;
  for (const [i, candidate] of pending.entries()) {
    const permission = reads
      ? permissionValues(candidate.permission, reads[i] ?? null)
      : coveredValues(candidate.permission, covered);
    views.set(candidate.row.name, dynamicView(candidate, permission, alwaysLoaded));
  }
}

export function dynamicView(
  { row, def, classes }: Candidate,
  { enabled, override }: ReturnType<typeof coveredValues>,
  alwaysLoaded: ReadonlySet<string>,
): ToolDefinitionView {
  return {
    name: def.name,
    origin: def.origin,
    originRef: def.originRef,
    group: def.origin,
    titleKey: 'tool.label.used',
    description: toolDescription(def.description),
    classes,
    effectiveClasses: override === null ? [...classes] : effectiveClasses({ ...def, override }),
    dynamicClasses: false,
    taints: true,
    deferred: isDeferrableRow({ ...row, group_key: def.origin }, alwaysLoaded),
    enabled,
    tokenEstimate: def.tokenEstimate,
  };
}

export function entriesFor(
  rows: DefinitionRow[],
  views: Map<string, ToolDefinitionView>,
  live: Map<string, DynamicToolDefinition>,
  allowed?: readonly ToolClass[],
  visible?: readonly ToolClass[],
) {
  const entries = [];
  for (const row of rows) {
    const view = views.get(row.name);
    if (!view || (allowed && !visibleTo(view, allowed)) || (visible && !visibleTo(view, visible)))
      continue;
    const def = row.origin === 'native' ? undefined : live.get(row.name);
    entries.push({ view, row, def });
  }
  return entries;
}
