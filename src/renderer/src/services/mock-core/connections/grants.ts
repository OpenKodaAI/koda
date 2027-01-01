import type { Agent } from '@koda/contracts/entities/agent';
import type { IntegrationGrantView } from '@koda/contracts/entities/integrations';
import type { MockContext } from '../handlers/types';
import type { Entry } from './catalogue';

type AgentId = Agent['id'];

function setLinks(entry: Entry, { agentId, access }: IntegrationGrantView, copyFrom?: AgentId) {
  const { accounts } = entry.view;
  const source = copyFrom ?? agentId;
  const linked = accounts.filter((item) => item.agentIds.includes(source));
  const fallback =
    !copyFrom && !linked.length ? accounts.find((item) => item.isDefault) : undefined;
  let changed = false;
  for (const item of accounts) {
    const desired = access !== 'off' && (linked.includes(item) || fallback === item);
    if (desired === item.agentIds.includes(agentId)) continue;
    changed = true;
    if (desired) item.agentIds.push(agentId);
    else item.agentIds = item.agentIds.filter((id) => id !== agentId);
  }
  return changed;
}

export function setGrant(entry: Entry, row: IntegrationGrantView, copyFrom?: AgentId) {
  const prior = entry.grants.find((g) => g.agentId === row.agentId);
  const linked = setLinks(entry, row, copyFrom);
  if (!prior && row.access === 'off') return linked;
  if (
    prior &&
    prior.access === row.access &&
    prior.askFirst === row.askFirst &&
    prior.replyInPlace === row.replyInPlace
  )
    return linked;
  if (prior) Object.assign(prior, row);
  else entry.grants.push(row);
  return true;
}

export function writeAgentGrants(
  ctx: MockContext,
  agent: Agent,
  edits: Agent['tools'],
  copyFrom?: AgentId,
) {
  const tools = new Map(agent.tools.map((tool) => [tool.integrationId, tool]));
  const changed: Entry[] = [];
  for (const tool of edits) {
    const { integrationId } = tool;
    const entry = ctx.state.connections.catalogue.get(integrationId);
    if (!entry) continue;
    const prior = entry.grants.find((g) => g.agentId === (copyFrom ?? agent.id));
    const disabled =
      tool.access === 'off' || (copyFrom !== undefined && entry.view.kind === 'bridge');
    const row: IntegrationGrantView = {
      agentId: agent.id,
      access: disabled ? 'off' : tool.access,
      askFirst: disabled || tool.requiresApproval,
      replyInPlace: !disabled && (prior?.replyInPlace ?? false),
    };
    if (setGrant(entry, row, copyFrom)) changed.push(entry);
    if (entry.grants.some((g) => g.agentId === agent.id)) {
      tools.set(integrationId, {
        integrationId,
        access: row.access,
        requiresApproval: row.askFirst,
      });
    } else tools.delete(integrationId);
  }
  agent.tools = [...tools.values()];
  return changed;
}
