import * as z from 'zod';
import { ToolClassSchema } from '@koda/contracts/entities/tool';
import { KodaError } from '../../kernel';
import { definitionRisk } from '../../mcp';
import type { KnowledgeRuntime } from './m5-knowledge';
import { pageTools, type Pages } from './m5-knowledge-pages';

const hints = z.object({
  readOnlyHint: z.boolean().optional(),
  destructiveHint: z.boolean().optional(),
  openWorldHint: z.boolean().optional(),
});
const reads = (classes: readonly string[]) => classes.every((c) => c === 'read' || c === 'network');
export function approved(d: KnowledgeRuntime, id: Pages, accountId: string) {
  const tools = pageTools[id];
  const rows = d.db.conn
    .prepare<
      [string, string, string],
      {
        server_id: string;
        input_schema_json: string;
        name: string;
        risk_json: string;
        annotations_json: string | null;
      }
    >(
      `SELECT t.server_id,t.input_schema_json,t.name,t.risk_json,t.annotations_json FROM mcp_tools t JOIN mcp_servers s ON s.id=t.server_id
    WHERE s.integration_account_id=? AND s.origin='integration' AND s.transport='http' AND s.scope_kind='workspace'
    AND s.enabled=1 AND s.consented_hash=s.config_hash AND t.name IN (?,?) AND t.state='approved'
    AND t.user_enabled=1 AND t.def_hash=t.approved_hash LIMIT 3`,
    )
    .all(accountId, tools[0], tools[1]);
  if (rows.length !== 2 || rows[0]?.server_id !== rows[1]?.server_id) return undefined;
  const allowed = rows.every((row) => {
    const policy = d.policy.classify(id, row.name);
    if (!policy?.enabled || !reads(policy.classes)) return false;
    const annotations = hints.safeParse(JSON.parse(row.annotations_json ?? '{}'));
    const raised = z.array(ToolClassSchema).safeParse(JSON.parse(row.risk_json));
    if (!annotations.success || !raised.success) return false;
    return reads(definitionRisk('http', annotations.data, raised.data, policy.readOnly).declared);
  });
  return allowed ? rows.find((row) => row.name === tools[0])?.input_schema_json : undefined;
}
export function authorizedRead(d: KnowledgeRuntime, id: string, accountId: string, tool: string) {
  const row = d.db.conn
    .prepare<[string, string, number], { granted_scopes: string }>(
      "SELECT granted_scopes FROM integration_accounts WHERE id=? AND integration_id=? AND status='connected' AND (expires_at IS NULL OR expires_at>?)",
    )
    .get(accountId, id, d.clock.now());
  if (!row) throw new KodaError('integrations.account_expired');
  const policy = d.policy.classify(id, tool);
  if (!policy?.enabled || !reads(policy.classes)) throw new KodaError('integrations.scope_missing');
  const scopes = new Set(row.granted_scopes.split(' '));
  const required = d.catalogue
    .get(id)
    .scopes.filter((s) => policy.scopeIds.includes(s.id))
    .flatMap((s) => s.oauthScopes ?? []);
  if (!required.every((s) => scopes.has(s))) throw new KodaError('integrations.scope_missing');
}
