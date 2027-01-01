import { TOOL_CLASSES, type ToolClass } from '@koda/contracts/entities/tool';
import type { IntegrationEntry } from '@koda/contracts/integration-catalogue';
import type { IntegrationClassification, RoutingDeps } from './ports';

// Vendor tools are identifiers. A filesystem glob would change case and separator rules by host.
function matches(pattern: string, name: string) {
  if (!pattern.includes('*') && !pattern.includes('?')) return pattern === name;
  let row = [true];
  for (const token of pattern) {
    const next = [token === '*' && !!row[0]];
    for (let i = 0; i < name.length; i++) {
      next.push(
        token === '*'
          ? !!(next[i] || row[i + 1])
          : !!row[i] && (token === '?' || name[i] === token),
      );
    }
    row = next;
  }
  return row[name.length] === true;
}
export function policies(entry: IntegrationEntry, name: string) {
  return entry.toolPolicy?.filter((p) => matches(p.match, name)) ?? [];
}
export const onlyReads = (classes: readonly ToolClass[]) =>
  classes.every((c) => c === 'read' || c === 'network');
export function classifyTool(
  deps: RoutingDeps,
  id: string,
  name: string,
  classes: readonly ToolClass[] = [],
): IntegrationClassification | null {
  const entry = deps.catalogue.get(id);
  const scopes = entry.scopes.filter((s) => s.tools.some((p) => matches(p, name)));
  const native = entry.native?.tools.find((t) => t.name === name);
  if (!scopes.length || (!entry.mcp && !native)) return null;
  const rules = policies(entry, name);
  const risk = new Set<ToolClass>([...classes, ...(native?.classes ?? [])]);
  addRisk(risk, entry, scopes, rules);
  const readOnly = rules.some((p) => p.readOnly) && !risk.has('write');
  return {
    classes: TOOL_CLASSES.filter((cls) => risk.has(cls)),
    scopeIds: scopes.map((s) => s.id),
    enabled: scopes.every((s) => deps.scopeEnabled(id, s.id)),
    readOnly,
    replyTool: rules.some((p) => p.replyTool === true),
    recipientArgs: [...new Set(rules.flatMap((r) => r.recipientArgs ?? []))],
    taints: true,
  };
}

function addRisk(
  risk: Set<ToolClass>,
  entry: IntegrationEntry,
  scopes: IntegrationEntry['scopes'],
  rules: ReturnType<typeof policies>,
) {
  if (entry.mcp) risk.add(entry.mcp.launch ? 'execute' : 'network');
  for (const s of scopes) {
    risk.add(s.access);
    for (const cls of s.riskClasses ?? []) risk.add(cls);
    if (s.risky) risk.add('send');
  }
  for (const rule of rules) for (const cls of rule.classes ?? []) risk.add(cls);
}
