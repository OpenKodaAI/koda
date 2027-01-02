import * as z from 'zod';
import { definitionRisk } from '../../mcp';
import { ToolClassSchema } from '@koda/contracts/entities/tool';
import type { IntegrationClassification, PolicyTool, RoutingDeps } from './ports';

const annotations = z.object({
  readOnlyHint: z.boolean().optional(),
  destructiveHint: z.boolean().optional(),
  openWorldHint: z.boolean().optional(),
});
const risks = z.array(ToolClassSchema).max(9);
interface Definition {
  risk_json: string;
  annotations_json: string | null;
  transport: 'stdio' | 'http';
}
function fromDefinition(row: Definition, readOnly: boolean) {
  const raised = risks.parse(JSON.parse(row.risk_json));
  const hints = annotations.parse(JSON.parse(row.annotations_json ?? '{}'));
  const risk = definitionRisk(row.transport, hints, raised, readOnly);
  return [...risk.declared, ...risk.defaults];
}
export function reviewed(
  deps: RoutingDeps,
  tool: Omit<PolicyTool, 'agentId'>,
  accountId: string,
  policy: IntegrationClassification,
) {
  if (!tool.definitionHash) return null;
  const rows = deps.db.conn
    .prepare<[string, string, string], Definition>(
      `select t.risk_json,t.annotations_json,s.transport from mcp_tools t join mcp_servers s on s.id=t.server_id
 where s.integration_account_id=? and s.origin='integration' and s.enabled=1 and s.consented_hash=s.config_hash
 and t.name=? and t.state='approved' and t.user_enabled=1 and t.def_hash=t.approved_hash and t.def_hash=? limit 2`,
    )
    .all(accountId, tool.name, tool.definitionHash);
  if (rows.length !== 1 || !rows[0]) return null;
  try {
    return fromDefinition(rows[0], policy.readOnly);
  } catch {
    return null;
  }
}
