import * as z from 'zod';
import {
  McpToolViewSchema,
  type McpToolList,
  type McpToolView,
} from '@koda/contracts/entities/mcp';
import { ToolClassSchema, type ToolClass } from '@koda/contracts/entities/tool';
import type { Db, WriteTx } from '../../db';
import { KodaError } from '../../kernel';
import { canonicalJson, toolDigest } from '../../tools';
import {
  definition,
  toolsHash,
  compareNames,
  type Candidate,
  type Namespace,
  type Definition,
} from './definition';

const bit = z.literal([0, 1]);
const nullable = z.string().nullable();
const serverRow = z.object({
  id: z.string(),
  name: z.string(),
  transport: z.enum(['stdio', 'http']),
  scope_kind: z.enum(['workspace', 'agent', 'project']),
  scope_id: nullable,
  host_id: nullable,
  integration_id: nullable,
  is_default: bit.nullable(),
  integration_account_id: nullable,
  enabled: bit,
  config_hash: z.string(),
  consented_hash: nullable,
  auto_accept_tool_changes: bit,
  call_timeout_ms: z.int(),
  concurrency: z.int().min(1).max(32),
  updated_at: z.int(),
});
export type ServerRow = z.infer<typeof serverRow>;
export type PolicyClasses = (
  integrationId: string,
  name: string,
) => { classes: readonly ToolClass[]; readOnly: boolean } | null;
type Reader = Pick<Db, 'conn'>;
export function readServer(db: Reader, id: string) {
  const raw = db.conn
    .prepare(
      `SELECT s.*,a.integration_id,a.is_default FROM mcp_servers s LEFT JOIN integration_accounts a
 ON a.id=s.integration_account_id WHERE s.id=?`,
    )
    .get(id);
  if (!raw) throw new KodaError('mcp.not_found');
  return serverRow.parse(raw);
}
export function namespace(row: ServerRow, classes: PolicyClasses): Namespace {
  const id = row.integration_id;
  return id
    ? { prefix: id, transport: row.transport, policy: (name) => classes(id, name) }
    : { prefix: 'mcp__' + row.name, transport: row.transport };
}
const stored = z.object({
  name: z.string(),
  exposed_name: z.string(),
  title: nullable,
  description: nullable,
  input_schema_json: z.string(),
  output_schema_json: nullable,
  annotations_json: nullable,
  ui_json: nullable,
  def_hash: z.string(),
  approved_hash: nullable,
  approved_definition_json: nullable,
  rejected_hash: nullable,
  state: McpToolViewSchema.shape.state,
  user_enabled: bit,
  risk_json: z.string(),
  seen_at: z.int(),
});
type Stored = z.infer<typeof stored>;
export type Observed = Candidate & {
  approvedHash: string | null;
  approved: string | null;
  rejectedHash: string | null;
  enabled: boolean;
  state: McpToolView['state'];
  seenAt: number;
  raised: ToolClass[];
};
const json = (raw: string | null): unknown => (raw === null ? undefined : JSON.parse(raw));
function restore(row: Stored, target: Namespace): Observed {
  const data = {
    name: row.name,
    title: row.title ?? undefined,
    description: row.description ?? undefined,
    inputSchema: json(row.input_schema_json),
    outputSchema: json(row.output_schema_json),
    annotations: json(row.annotations_json),
    _meta: row.ui_json === null ? undefined : { ui: json(row.ui_json) },
  };
  const raised = z.array(ToolClassSchema).parse(json(row.risk_json));
  const candidate = definition(data, target, raised);
  if (
    candidate.hash !== row.def_hash ||
    (row.approved_definition_json !== null &&
      toolDigest(row.approved_definition_json) !== row.approved_hash) ||
    (row.state === 'approved' && row.approved_definition_json !== candidate.json)
  )
    throw new KodaError('mcp.hash_stale');
  return {
    ...candidate,
    state: row.state,
    approvedHash: row.approved_hash,
    approved: row.approved_definition_json,
    rejectedHash: row.rejected_hash,
    enabled: row.user_enabled === 1,
    seenAt: row.seen_at,
    raised,
  };
}

export function entries(db: Reader, id: string, target: Namespace) {
  return restoreEntries(readToolRows(db, id), target);
}

export function readToolRows(db: Reader, id: string) {
  return db.conn
    .prepare<[string], unknown[]>(
      `SELECT ${names.join(',')} FROM mcp_tools WHERE server_id=? ORDER BY name`,
    )
    .raw()
    .all(id);
}

export function restoreEntries(rows: readonly unknown[][], target: Namespace) {
  try {
    return rows.map((values) => {
      const row = Object.fromEntries(names.map((name, i) => [name, values[i]]));
      return restore(stored.parse(row), target);
    });
  } catch {
    throw new KodaError('mcp.hash_stale');
  }
}
function diff(row: Observed) {
  if (row.state !== 'changed' || !row.approved) return {};
  const before = definition(json(row.approved), { prefix: 'mcp', transport: 'http' }).tool;
  const keys: (keyof Definition)[] = [
    'name',
    'description',
    'title',
    'annotations',
    'inputSchema',
    'outputSchema',
    '_meta',
  ];
  const changedFields = keys.filter((k) => canonicalJson(before[k]) !== canonicalJson(row.tool[k]));
  return {
    changedFields,
    previous: {
      description: before.description ?? '',
      inputSchema: before.inputSchema,
      ...(before.outputSchema ? { outputSchema: before.outputSchema } : {}),
    },
  };
}
export function toolView(row: Observed): McpToolView {
  const { tool } = row;
  return {
    name: tool.name,
    exposedName: row.name,
    description: tool.description ?? '',
    ...(tool.title !== undefined ? { title: tool.title } : {}),
    state: row.state,
    enabled: row.enabled,
    risk: row.risk,
    inputSchema: tool.inputSchema,
    ...(tool.outputSchema ? { outputSchema: tool.outputSchema } : {}),
    ...diff(row),
  };
}
export function list(entries: Observed[], server: ServerRow, truncated = false): McpToolList {
  const live = entries
    .filter((row) => row.state !== 'removed')
    .sort((a, b) => compareNames(a.tool.name, b.tool.name));
  const reviews = live.map((r) => [
    r.tool.name,
    r.state,
    r.enabled,
    r.approvedHash,
    r.rejectedHash,
    r.risk,
  ]);
  const revision = toolDigest(
    canonicalJson([
      server.id,
      server.config_hash,
      server.consented_hash,
      server.enabled,
      toolsHash(live),
      reviews,
    ]),
  );
  return {
    tools: live.map(toolView),
    toolsHash: revision,
    ...(truncated ? { warning: { key: 'mcp.tool_limit' } } : {}),
  };
}
export function accept(row: Observed): Observed {
  return {
    ...row,
    state: 'approved',
    approvedHash: row.hash,
    approved: row.json,
    rejectedHash: row.rejectedHash === row.hash ? null : row.rejectedHash,
  };
}

const fields = [
  'exposed_name',
  'title',
  'description',
  'input_schema_json',
  'output_schema_json',
  'annotations_json',
  'ui_json',
  'ui_resource_uri',
  'def_hash',
  'approved_hash',
  'approved_definition_json',
  'rejected_hash',
  'state',
  'user_enabled',
  'risk_json',
  'token_estimate',
  'seen_at',
];
const names = ['server_id', 'name', ...fields];
const saveSql = `INSERT INTO mcp_tools(${names.join(',')}) VALUES(${names.map(() => '?').join(',')})
 ON CONFLICT(server_id,name) DO UPDATE SET ${fields.map((c) => c + '=excluded.' + c).join(',')}`;
export function save(tx: WriteTx, id: string, rows: Observed[]) {
  const upsert = tx.conn.prepare(saveSql);
  return rows.map((row) => {
    const { tool } = row;
    const ui = tool._meta?.ui;
    const uri = ui?.['resourceUri'];
    const values = [
      id,
      tool.name,
      row.name,
      tool.title ?? null,
      tool.description ?? null,
      canonicalJson(tool.inputSchema),
      tool.outputSchema ? canonicalJson(tool.outputSchema) : null,
      tool.annotations ? canonicalJson(tool.annotations) : null,
      ui ? canonicalJson(ui) : null,
      typeof uri === 'string' && uri.startsWith('ui://') ? uri : null,
      row.hash,
      row.approvedHash,
      row.approved,
      row.rejectedHash,
      row.state,
      Number(row.enabled),
      canonicalJson(row.raised),
      row.tokenEstimate,
      row.seenAt,
    ];
    upsert.run(values);
    return values;
  });
}
