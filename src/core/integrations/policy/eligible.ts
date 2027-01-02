import { TOOL_CLASSES, type ToolClass } from '@koda/contracts/entities/tool';
import { AccountIdSchema } from '@koda/contracts/entities/integrations';
import type { IntegrationClassification, PolicyTool, RoutingDeps } from './ports';
import { classifyTool, onlyReads } from './classify';
import { reviewed } from './approval';

export function tokens(raw: string) {
  return new Set(raw.split(' ').filter(Boolean));
}
export function oauth(method: string) {
  return [
    'oauth-mcp',
    'device',
    'oauth-pkce',
    'byo-oauth',
    'client-credentials',
    'authorize-token',
  ].includes(method);
}
interface Account {
  id: string;
  name: string;
  handle: string;
  is_default: number;
  auth_method: string;
  granted_scopes: string;
}
export function connectedAccounts(deps: RoutingDeps, id: string, agentId: string) {
  return deps.db.conn
    .prepare<[string, string, number], Account>(
      `select a.id,a.name,a.handle,a.is_default,a.auth_method,a.granted_scopes
 from integration_accounts a join integration_account_agents l on a.id=l.account_id
 join agents g on g.id=l.agent_id where a.integration_id=? and l.agent_id=? and a.status='connected'
 and (a.expires_at is null or a.expires_at>?) and g.state not in ('deleting','archived')
 order by a.is_default desc,a.connected_at,a.id`,
    )
    .all(id, agentId, deps.clock.now())
    .filter((account) => AccountIdSchema.safeParse(account.id).success);
}

/**
 * Whether an account can run a tool at all, whoever asks: its sign-in covers the permission, and a
 * definition of a server is the reviewed one. The classes that the review adds, or null.
 */
export function reach(
  deps: RoutingDeps,
  tool: Omit<PolicyTool, 'agentId'>,
  policy: IntegrationClassification,
  account: Pick<Account, 'id' | 'auth_method' | 'granted_scopes'>,
): readonly ToolClass[] | null {
  const { id, name } = tool;
  const entry = deps.catalogue.get(id);
  const required = entry.scopes
    .filter((s) => policy.scopeIds.includes(s.id))
    .flatMap((s) => s.oauthScopes ?? []);
  const scopes = tokens(account.granted_scopes);
  if ((oauth(account.auth_method) || id === 'shopify') && !required.every((s) => scopes.has(s)))
    return null;
  if (
    id === 'youtube' &&
    account.auth_method === 'token' &&
    !policy.scopeIds.every((s) => s === 'read')
  )
    return null;
  const mixed = entry.mcp && entry.native;
  const rest = mixed && account.auth_method !== 'oauth-mcp';
  if (
    rest &&
    (!entry.auth.some((a) => a.type === account.auth_method) ||
      tool.definitionHash !== undefined ||
      !entry.native?.tools.some((t) => t.name === name))
  )
    return null;
  return entry.mcp && !rest ? reviewed(deps, tool, account.id, policy) : [];
}

export function eligible(deps: RoutingDeps, tool: PolicyTool, collision: boolean) {
  const { agentId, id, name } = tool;
  const grant = deps.grant(id, agentId);
  if (!grant || grant.access === 'off') return [];
  const policy = classifyTool(deps, id, name, tool.classes);
  if (!policy?.enabled) return [];
  return connectedAccounts(deps, id, agentId).flatMap((account) => {
    if (collision && !account.is_default) return [];
    if (tool.pinnedAccountId !== undefined && tool.pinnedAccountId !== account.id) return [];
    if (tool.deliveringAccountId !== undefined && tool.deliveringAccountId !== account.id)
      return [];
    const extra = reach(deps, tool, policy, account);
    if (!extra) return [];
    const classes = TOOL_CLASSES.filter((c) => policy.classes.includes(c) || extra.includes(c));
    if (!permitted(classes, grant.access, tool.deliveringAccountId !== undefined, policy.replyTool))
      return [];
    return [{ account, classes, grant, replyTool: policy.replyTool }];
  });
}
function permitted(
  classes: readonly ToolClass[],
  access: string,
  external: boolean,
  reply: boolean,
) {
  if (onlyReads(classes)) return true;
  if (access !== 'write') return false;
  if (!external) return true;
  return (
    reply &&
    classes.includes('send') &&
    classes.every((c) => ['read', 'write', 'network', 'send'].includes(c))
  );
}
