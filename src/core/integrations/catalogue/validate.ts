import {
  IntegrationCatalogueSchema,
  type IntegrationEntry,
  type IntegrationToolPolicy,
  type IntegrationAuthMethod,
} from '@koda/contracts/integration-catalogue';
import { KodaError } from '../../kernel';

const order: Record<IntegrationAuthMethod['type'], number> = {
  cli: 0,
  'oauth-mcp': 1,
  'oauth-pkce': 2,
  device: 3,
  'byo-oauth': 4,
  'client-credentials': 4,
  'authorize-token': 4,
  token: 5,
  'connection-string': 5,
  'secret-url': 5,
  none: 5,
};

function validOrder(row: IntegrationEntry) {
  let previous = -1;
  for (const auth of row.auth) {
    const rank = order[auth.type];
    if (rank < previous || !auth.guideUrl) return false;
    if (auth.type === 'oauth-mcp' && (!auth.issuer || !row.mcp?.url)) return false;
    previous = rank;
  }
  return true;
}

function validCoverage(row: IntegrationEntry) {
  const policy = new Map(row.toolPolicy?.map((p) => [p.match, p]));
  if (policy.size !== row.toolPolicy?.length) return false;
  if (!validScopeCoverage(row, policy)) return false;
  if (!row.native) return !row.connector;
  return !!row.connector && validNative(row.native.tools, row.scopes, policy);
}

function validNative(
  tools: NonNullable<IntegrationEntry['native']>['tools'],
  scopeList: IntegrationEntry['scopes'],
  policy: ReadonlyMap<string, IntegrationToolPolicy>,
) {
  const scopes = new Map(scopeList.map((s) => [s.id, s]));
  const native = new Set<string>();
  for (const tool of tools) {
    const scope = scopes.get(tool.scope);
    if (!scope?.tools.includes(tool.name) || native.has(tool.name)) return false;
    native.add(tool.name);
    const risk = policy.get(tool.name)?.classes;
    if (!risk?.every((c) => tool.classes.includes(c))) return false;
    if (scope.access === 'read' && tool.classes.some((c) => c !== 'read' && c !== 'network'))
      return false;
  }
  return native.size > 0;
}

function validRule(s: IntegrationEntry['scopes'][number], rule: IntegrationToolPolicy | undefined) {
  if (!rule?.classes?.includes(s.access)) return false;
  if (s.access === 'write') return !rule.readOnly && !s.defaultEnabled;
  return rule.classes.every((c) => c === 'read' || c === 'network');
}

function validScopeCoverage(
  row: IntegrationEntry,
  policy: ReadonlyMap<string, IntegrationToolPolicy>,
) {
  const sets = new Set<string>();
  for (const s of row.scopes) {
    if (!s.tools.length || !s.riskClasses?.includes(s.access)) return false;
    for (const name of s.tools) {
      if (sets.has(name) || name === '*') return false;
      if (!validRule(s, policy.get(name))) return false;
      sets.add(name);
    }
  }
  return policy.size === sets.size;
}

function validRow(row: IntegrationEntry) {
  if (row.kind === 'link') return !row.multiAccount && !row.scopes.length;
  return row.evidence === 'integrations/' + row.id + '.md' && validOrder(row) && validCoverage(row);
}

export function validateCatalogue(input: unknown) {
  // Boot validates the bundle once, so compiling per-shape parsers costs more than it saves.
  const parsed = IntegrationCatalogueSchema.safeParse(input, { jitless: true });
  if (!parsed.success || !parsed.data.entries.every(validRow))
    throw new KodaError('core.invalid_config');
  return parsed.data.entries;
}
