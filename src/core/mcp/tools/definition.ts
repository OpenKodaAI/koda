import { ToolSchema } from '@modelcontextprotocol/core';
import * as z from 'zod';
import { McpToolNameSchema, type McpToolView } from '@koda/contracts/entities/mcp';
import type { ToolClass } from '@koda/contracts/entities/tool';
import { KodaError } from '../../kernel';
import {
  canonicalJson,
  estimateTokens,
  normaliseToolName,
  toolDigest,
  sortClasses,
} from '../../tools';

export const MAX_TOOLS = 200;
type Transport = 'http' | 'stdio';
export interface Namespace {
  prefix: string;
  transport: Transport;
  policy?(name: string): { classes: readonly ToolClass[]; readOnly: boolean } | null;
}
const schema = z.record(z.string(), z.json());
const snapshot = ToolSchema.pick({
  name: true,
  title: true,
  description: true,
  annotations: true,
}).extend({
  name: McpToolNameSchema,
  inputSchema: schema,
  outputSchema: schema.optional(),
  _meta: z.object({ ui: schema }).optional(),
});
export type Definition = z.infer<typeof snapshot>;
export type Candidate = ReturnType<typeof definition>;

export function definitionRisk(
  transport: Transport,
  hints: Definition['annotations'],
  raised: readonly ToolClass[],
  catalogueReadOnly = false,
) {
  const declared = new Set(raised);
  if (!catalogueReadOnly && hints?.readOnlyHint !== true) declared.add('write');
  if (hints?.destructiveHint) declared.add('delete');
  if (hints?.openWorldHint) declared.add('send');
  const defaults: ToolClass[] = [transport === 'http' ? 'network' : 'execute'];
  return { declared: sortClasses(declared), defaults };
}

function parseTool(raw: unknown) {
  const wire = ToolSchema.safeParse(raw);
  if (!wire.success) throw new KodaError('mcp.invalid_config');
  const ui = wire.data._meta?.['ui'];
  const result = snapshot.safeParse({ ...wire.data, _meta: ui === undefined ? undefined : { ui } });
  if (!result.success) throw new KodaError('mcp.invalid_config');
  return result.data;
}
const audiences = z.array(z.enum(['app', 'model'])).min(1);
export type Audience = 'model' | 'app' | 'index';

export function visibleTo(tool: Definition, audience: Audience) {
  const visibility = tool._meta?.ui['visibility'];
  if (visibility === undefined) return true;
  const explicit = audiences.safeParse(visibility);
  return explicit.success && (audience === 'index' || explicit.data.includes(audience));
}

export function definition(raw: unknown, target: Namespace, raised: readonly ToolClass[] = []) {
  const tool = parseTool(raw);
  const json = canonicalJson(tool);
  const name = normaliseToolName(target.prefix + '__' + tool.name);
  const policy = target.policy?.(tool.name);
  const source = definitionRisk(
    target.transport,
    tool.annotations,
    [...(policy?.classes ?? []), ...raised],
    policy?.readOnly,
  );
  const risk = sortClasses([...source.declared, ...source.defaults]);
  return {
    tool,
    json,
    hash: toolDigest(json),
    name,
    risk,
    source,
    tokenEstimate: estimateTokens(json),
  };
}

export const compareNames = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);
export function catalogue(rows: readonly unknown[], target: Namespace) {
  const originals = new Set<string>();
  const exposed = new Set<string>();
  const items = rows
    .map((raw) => definition(raw, target))
    .sort((a, b) => compareNames(a.tool.name, b.tool.name));
  for (const row of items) {
    if (originals.has(row.tool.name) || exposed.has(row.name))
      throw new KodaError('tool.name_conflict');
    originals.add(row.tool.name);
    exposed.add(row.name);
  }
  return { items: items.slice(0, MAX_TOOLS), truncated: items.length > MAX_TOOLS };
}
export function toolsHash(items: readonly Pick<Candidate, 'hash' | 'tool'>[]) {
  const pairs = items.map((item) => [item.tool.name, item.hash] as const);
  pairs.sort(([a], [b]) => compareNames(a, b));
  return toolDigest(canonicalJson(pairs));
}

export interface PriorReview {
  state: McpToolView['state'];
  hash: string;
  approvedHash: string | null;
  rejectedHash: string | null;
  risk: readonly ToolClass[];
}

export function reviewState(
  before: PriorReview | undefined,
  next: Candidate,
  auto: boolean,
): McpToolView['state'] {
  if (!before) return 'pending';
  if (before.rejectedHash === next.hash) return 'rejected';
  if (before.approvedHash === next.hash) return 'approved';
  if (before.state === 'changed') return 'changed';
  if (before.state !== 'approved' || before.hash !== before.approvedHash) return 'pending';
  return auto && next.risk.every((c) => before.risk.includes(c)) ? 'approved' : 'changed';
}
