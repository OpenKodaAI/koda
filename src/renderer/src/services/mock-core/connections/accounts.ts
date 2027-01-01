import type { IntegrationGrantView } from '@koda/contracts/entities/integrations';
import { summarizeAccounts } from '../../../domain/integration-summary';
import type { MockContext } from '../handlers/types';
import { fail, result } from '../kernel';
import type { Agent } from '@koda/contracts/entities/agent';
import { setGrant, writeAgentGrants } from './grants';
import { removeLinks } from '../work/sources';
import { account, type Entry } from './catalogue';
import { ok, page, privateForm, ttl, type Handlers } from './shared';

export function publish(ctx: MockContext, entry: Entry) {
  const view = entry.view;
  Object.assign(view, summarizeAccounts(view.accounts));
  return result(view, ctx.kernel.change('integrations', view.id));
}
function grant(ctx: MockContext, entry: Entry, row: IntegrationGrantView) {
  const agent = ctx.state.agent(row.agentId);
  if (!setGrant(entry, row)) return;
  const integrationId = entry.view.id;
  const tools = agent.tools.filter((t) => t.integrationId !== integrationId);
  tools.push({ integrationId, access: row.access, requiresApproval: row.askFirst });
  ctx.state.putAgent({ ...agent, tools });
  ctx.kernel.change('tools', null);
}

export function commitAgent(
  ctx: MockContext,
  agent: Agent,
  edits: Agent['tools'],
  copyFrom?: Agent['id'],
) {
  const changed = writeAgentGrants(ctx, agent, edits, copyFrom);
  ctx.state.putAgent(agent);
  for (const entry of changed) {
    publish(ctx, entry);
    ctx.kernel.change('tools', null);
  }
  return ctx.kernel.head;
}

function retireUnlinked(
  ctx: MockContext,
  entry: Entry,
  previous: IntegrationGrantView['agentId'][],
) {
  for (const agentId of previous) {
    if (!entry.view.accounts.some((a) => a.agentIds.includes(agentId)))
      grant(ctx, entry, { agentId, access: 'off', askFirst: true, replyInPlace: false });
  }
}
function disconnect(ctx: MockContext, id: string, accountId?: string) {
  const connections = ctx.state.connections;
  const entry = connections.entry(id);
  if (accountId) account(entry, accountId);
  connections.cancelConnect(id);
  removeLinks(ctx, (link) => link.source === id && (!accountId || link.accountId === accountId));
  entry.view.accounts = entry.view.accounts.filter((row) => {
    if (accountId && row.id !== accountId) return true;
    connections.confirmations.delete(row.id);
    connections.postgresIdentity.delete(row.id);
    return false;
  });
  retireUnlinked(ctx, entry, entry.view.agentIds);
  return publish(ctx, entry);
}
export const accountHandlers = {
  'integrations.list': (_, ctx) =>
    Array.from(ctx.state.connections.catalogue.values(), (e) => e.view),
  'integrations.get': ({ id }, ctx) => {
    const { view, methods, grants } = ctx.state.connections.entry(id);
    return { ...view, methods, grants };
  },
  'integrations.listActivity': ({ integrationId, accountId, cursor, limit }, ctx) => {
    const { activity } = ctx.state.connections.entry(integrationId);
    return page(
      activity.filter((row) => !accountId || row.accountId === accountId),
      cursor,
      limit,
    );
  },
  'integrations.connectMethods': ({ id, mode }, ctx) => {
    const entry = ctx.state.connections.entry(id);
    if (mode.kind === 'reconnect') account(entry, mode.accountId);
    if (mode.kind === 'add' && !entry.view.multiAccount)
      return entry.methods.map((m) => ({
        ...m,
        available: false,
        reason: { key: 'integrations.method_unavailable' },
      }));
    return entry.methods;
  },
  'integrations.setDefaultAccount': ({ id, accountId }, ctx) => {
    const entry = ctx.state.connections.entry(id);
    const selected = account(entry, accountId);
    for (const item of entry.view.accounts) item.isDefault = item === selected;
    return publish(ctx, entry);
  },
  'integrations.setAccountAgents': ({ id, accountId, agentIds }, ctx) => {
    const entry = ctx.state.connections.entry(id);
    const selected = account(entry, accountId);
    const ids = [...new Set(agentIds)].map((id) => ctx.state.agent(id).id);
    if (entry.view.kind === 'bridge' && ids.length > 1) fail('integrations.bridge_single_agent');
    const previous = selected.agentIds;
    selected.agentIds = ids;
    retireUnlinked(ctx, entry, previous);
    for (const agentId of ids) {
      if (!entry.grants.some((g) => g.agentId === agentId && g.access !== 'off'))
        grant(ctx, entry, { agentId, access: 'read', askFirst: true, replyInPlace: false });
    }
    return publish(ctx, entry);
  },
  'integrations.setAgentAccess': ({ id, agentId, access, askFirst, replyInPlace }, ctx) => {
    const entry = ctx.state.connections.entry(id);
    const agent = ctx.state.agent(agentId);
    if (access !== 'off' && !entry.view.accounts.length) fail('integrations.not_connected');
    if (!['read', 'write', 'off'].includes(access) || typeof askFirst !== 'boolean')
      fail('rpc.invalid_input');
    const prior = entry.grants.find((g) => g.agentId === agentId);
    grant(ctx, entry, {
      agentId: agent.id,
      access,
      askFirst: access === 'off' || askFirst,
      replyInPlace: access !== 'off' && (replyInPlace ?? prior?.replyInPlace ?? false),
    });
    const { value, changeSeq } = publish(ctx, entry);
    return result({ ...value, grants: entry.grants }, changeSeq);
  },
  'integrations.setScopeEnabled': ({ id, scopeId, enabled }, ctx) => {
    const entry = ctx.state.connections.entry(id);
    const scope =
      entry.view.scopes.find((s) => s.id === scopeId) ?? fail('integrations.scope_missing');
    const reconsent: (typeof entry.view.accounts)[number]['id'][] = [];
    if (!scope.granted && enabled && scope.risky) {
      for (const item of entry.view.accounts) {
        if (!item.method.includes('oauth')) continue;
        item.status = 'expired';
        item.statusReason = { key: 'integrations.scope_missing' };
        reconsent.push(item.id);
      }
    }
    scope.granted = enabled;
    const { value, changeSeq } = publish(ctx, entry);
    return result({ ...value, reconsent }, changeSeq);
  },
  'integrations.disconnectAccount': ({ id, accountId }, ctx) => disconnect(ctx, id, accountId),
  'integrations.disconnectAll': ({ id }, ctx) => disconnect(ctx, id),
  'integrations.checkAccount': ({ id, accountId }, ctx) => {
    const row = account(ctx.state.connections.entry(id), accountId);
    row.checkedAt = ctx.kernel.iso();
    return result(row, ctx.kernel.change('integrations', id));
  },
  'integrations.setApiCredential': ({ id, accountId, secretFormId }, ctx) => {
    const entry = ctx.state.connections.entry(id);
    const row = account(entry, accountId);
    if (entry.view.kind !== 'remote-mcp') fail('integrations.method_unavailable');
    if (secretFormId !== null) {
      const form = privateForm(
        ctx,
        secretFormId,
        'integration-connect',
        accountId,
        'integrations.apiCredential',
      );
      if (form.fieldNames.length !== 1 || form.secretFields[0] !== 'token')
        fail('integrations.api_credential_invalid');
      form.claimed = true;
      if (form.outcome !== 'ok') fail('integrations.api_credential_invalid');
    }
    row.apiCredentialSet = secretFormId !== null;
    row.apiScopes = row.apiCredentialSet
      ? entry.view.scopes.filter((s) => s.granted).map((s) => s.id)
      : [];
    return result({ ...ok, apiScopes: row.apiScopes }, ctx.kernel.change('integrations', id));
  },
  'integrations.setAllowOnHosts': ({ id, accountId, allow, challenge }, ctx) => {
    const { connections } = ctx.state;
    const entry = connections.entry(id);
    const row = account(entry, accountId);
    if (allow && id === 'postgres') fail('integrations.host_grant_unsupported');
    if (allow && !challenge) {
      const next = ctx.kernel.newId('confirm');
      connections.confirmations.set(accountId, {
        clientId: ctx.clientId,
        until: ctx.kernel.now() + ttl,
        challenge: next,
      });
      return result(
        {
          confirmationRequired: true as const,
          message: { key: 'integrations.host_token_risk' },
          challenge: next,
        },
        ctx.kernel.head,
      );
    }
    const pending = connections.confirmations.get(accountId);
    if (
      allow &&
      (!pending ||
        pending.challenge !== challenge ||
        pending.until <= ctx.kernel.now() ||
        pending.clientId !== ctx.clientId)
    )
      fail('rpc.forbidden');
    connections.confirmations.delete(accountId);
    row.allowOnHosts = allow;
    return publish(ctx, entry);
  },
  'integrations.authorizeHost': ({ id, accountId }, ctx) => {
    const row = account(ctx.state.connections.entry(id), accountId);
    if (id === 'postgres') fail('integrations.host_grant_unsupported');
    if (!row.allowOnHosts) fail('integrations.host_not_allowed');
    fail('host.autonomy_not_installed');
  },
  'integrations.revokeHostGrant': ({ id, accountId }, ctx) => {
    account(ctx.state.connections.entry(id), accountId);
    fail('integrations.host_grant_not_found');
  },
  'integrations.confirmHostGrantRevoked': () => fail('integrations.host_grant_not_found'),
} satisfies Handlers;

export function forgetMemberships(ctx: MockContext, agentId: IntegrationGrantView['agentId']) {
  for (const entry of ctx.state.connections.catalogue.values()) {
    if (!entry.view.agentIds.includes(agentId) && !entry.grants.some((g) => g.agentId === agentId))
      continue;
    for (const item of entry.view.accounts)
      item.agentIds = item.agentIds.filter((id) => id !== agentId);
    entry.grants = entry.grants.filter((g) => g.agentId !== agentId);
    publish(ctx, entry);
    ctx.kernel.change('tools', null);
  }
}
