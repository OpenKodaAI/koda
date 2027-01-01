import type { ConnectionCaller } from '@koda/contracts/rpc/connection-service';
import * as z from 'zod';
import type { IntegrationAccessRows } from '../../integrations';
import { KodaError } from '../../kernel';
import type { McpToolsDeps, createMcpTools } from '../../mcp';
import type { M5BridgeDeps } from './m5-bridge';
import type { KnowledgeRuntime } from './m5-knowledge';
import { authorizedRead } from './m5-knowledge-access';
import { contentVisibility } from './content-access';
import { includeTool } from './m5-servers';
import type { Kernel } from './types';

const grant = z.object({ id: z.string(), agentId: z.string() });
const membership = z.object({ id: z.string(), accountId: z.string() });
export function accessRows(policy: IntegrationAccessRows) {
  return {
    'integrations.setAgentAccess': async (_path: string, input: unknown) => {
      const row = grant.safeParse(input);
      return row.success ? policy.grant(row.data.id, row.data.agentId) : undefined;
    },
    'integrations.setAccountAgents': async (_path: string, input: unknown) => {
      const row = membership.safeParse(input);
      return row.success ? policy.membership(row.data.id, row.data.accountId) : undefined;
    },
  };
}
function refuse(): never {
  throw new KodaError('rpc.forbidden');
}
export function mcpChecks(
  k: Kernel,
  dependencies: () => KnowledgeRuntime,
  policy: IntegrationAccessRows,
  tools: () => ReturnType<typeof createMcpTools>,
) {
  const owner = k.db.conn
    .prepare(
      `SELECT lead_agent_id FROM conversations c JOIN sessions s
    ON c.id=s.conversation_id WHERE s.id=? AND c.deleted_at IS NULL AND c.status='active'
    AND s.status='active' AND s.mirror_of IS NULL`,
    )
    .pluck();
  const access = contentVisibility(k.db);
  const live = k.db.conn.prepare<
    [string, string, number],
    {
      scope_kind: string;
      scope_id: string | null;
      account_id: string | null;
      integration_id: string | null;
    }
  >(`
 SELECT s.scope_kind,s.scope_id,s.integration_account_id AS account_id,a.integration_id
 FROM mcp_servers s LEFT JOIN integration_accounts a ON a.id=s.integration_account_id
 WHERE s.id=? AND s.config_hash=? AND s.enabled=1 AND s.consented_hash=s.config_hash AND
 (s.integration_account_id IS NULL OR (a.status='connected' AND (a.expires_at IS NULL OR a.expires_at>?)))`);
  const account = k.db.conn
    .prepare('select integration_id from integration_accounts where id=?')
    .pluck();
  function integration(id: string) {
    const value = account.get(id);
    if (typeof value !== 'string') refuse();
    return value;
  }
  function server(
    id: string,
    hash: string,
    caller: ConnectionCaller,
    sessionId?: string,
    expected?: string,
  ) {
    if (caller.signal?.aborted) throw new KodaError('rpc.cancelled');
    const row = live.get(id, hash, k.clock.now());
    if (!row) refuse();
    if (!sessionId) return;
    const agentId = sessionAgent(sessionId, caller, expected);
    if (row.scope_kind !== 'workspace' && (row.scope_kind !== 'agent' || row.scope_id !== agentId))
      refuse();
    requireAccountAccess(agentId, row.integration_id, row.account_id);
  }
  function sessionAgent(sessionId: string, caller: ConnectionCaller, expected?: string) {
    const agentId = owner.get(sessionId);
    if (
      typeof agentId !== 'string' ||
      (expected && expected !== agentId) ||
      !access.agent(caller.principal, agentId)
    )
      refuse();
    return agentId;
  }
  function requireAccountAccess(agentId: string, idKey: string | null, accountId: string | null) {
    if (!accountId) return;
    if (!idKey) refuse();

    if (
      !policy.membership(idKey, accountId)?.agentIds.includes(agentId) ||
      (policy.grant(idKey, agentId)?.access ?? 'off') === 'off'
    )
      refuse();
  }
  const check: McpToolsDeps['check'] = (policy, caller, sessionId) =>
    server(policy.serverId, policy.configHash, caller, sessionId);
  const checkServer: M5BridgeDeps['checkServer'] = (id, hash, agentId, sessionId, caller) =>
    server(id, hash, caller, sessionId, agentId);
  const resolveTool: M5BridgeDeps['resolveTool'] = ({
    serverId,
    configHash,
    agentId,
    tool,
    args,
  }) => {
    const found = tools()
      .approved({ scope: { agentId }, appServerId: serverId })
      .filter(
        (v) =>
          v.server.id === serverId &&
          v.server.config_hash === configHash &&
          v.row.tool.name === tool,
      );
    const item = found[0];
    if (found.length !== 1 || !item) throw new KodaError('mcp.app_tool_foreign');
    return { toolName: item.row.name, args, accountId: item.server.integration_account_id };
  };
  return {
    check,
    checkServer,
    resolveTool,
    includeTool: (id: string, name: string) =>
      includeTool(dependencies().catalogue.get(integration(id)), name),
    checkAccount: (id: string, tool: string) =>
      authorizedRead(dependencies(), integration(id), id, tool),
  };
}
