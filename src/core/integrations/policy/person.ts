import { classifyTool } from './classify';
import { reach } from './eligible';
import type { PolicyTool, RoutingDeps } from './ports';

interface Row {
  id: string;
  auth_method: string;
  granted_scopes: string;
}

/**
 * Whether the person can run a tool with an account of their own, from a card in the chat (L16
 * §5.14). The access of an agent does not count: it is the person who asks. The permission still
 * has to be on, and the account has to be signed in for it.
 */
export function personRuns(deps: RoutingDeps) {
  const connected = deps.db.conn.prepare<[string, string, number], Row>(
    `select id,auth_method,granted_scopes from integration_accounts
      where id=? and integration_id=? and status='connected' and (expires_at is null or expires_at>?)`,
  );
  return (tool: Omit<PolicyTool, 'agentId'>, accountId: string): boolean => {
    const account = connected.get(accountId, tool.id, deps.clock.now());
    const policy = classifyTool(deps, tool.id, tool.name, tool.classes);
    return !!account && !!policy?.enabled && reach(deps, tool, policy, account) !== null;
  };
}
