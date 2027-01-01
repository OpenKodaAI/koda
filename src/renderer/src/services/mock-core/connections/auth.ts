import type { McpAuthEvent } from '@koda/contracts/entities/connection-flows';
import type { MockContext } from '../handlers/types';
import { fail, result } from '../kernel';
import { Journal } from './stream';
import { change, requireConsent } from './server';
import { type Handlers, ttl, ok, privateForm } from './shared';
import { account } from './catalogue';

const issuerOrigin = 'https://issuer.invalid';
function auth(ctx: MockContext, flowId: string, read = false) {
  const row = ctx.state.connections.auth.get(flowId);
  if (!row || ctx.clientId !== row.clientId) fail('mcp.oauth_flow_not_found');
  if (!row.events.end && ctx.kernel.now() >= row.until) {
    row.events.append({ state: 'timed-out' });
    row.events.finish();
  }
  if (!read && row.events.end) fail('mcp.oauth_flow_not_found');
  return row;
}

export const authHandlers = {
  'mcp.startAuth': (input, ctx) => {
    const { connections } = ctx.state;
    if ('accountDraft' in input) {
      const { integrationId, accountId } = input.accountDraft;
      const entry = connections.entry(integrationId);
      if (accountId) account(entry, accountId);
      if (!entry.methods.some((m) => m.type === 'oauth-mcp' && m.available))
        fail('integrations.method_unavailable');
    } else {
      const row = connections.server(input.serverId);
      requireConsent(row);
      if (row.view.transport !== 'http' || row.config.authKind !== 'oauth')
        fail('mcp.invalid_config');
    }
    const serverId = 'serverId' in input ? input.serverId : input.accountDraft.integrationId;
    const serverOrigin =
      'serverId' in input
        ? URL.parse(connections.server(serverId).view.endpoint)?.origin
        : 'https://fixture.invalid';
    if (!serverOrigin) fail('mcp.invalid_config');
    connections.cancelAuth(serverId);
    const flowId = ctx.kernel.newId('flow');
    const events = new Journal<McpAuthEvent>();
    events.append(
      { state: 'discovering' },
      { state: 'confirming-issuer', serverOrigin, issuerOrigin, reason: 'cross_domain' },
    );
    events.deadline(ctx, ttl, { state: 'timed-out' });
    connections.auth.set(flowId, {
      serverId,
      clientId: ctx.clientId,
      until: ctx.kernel.now() + ttl,
      events,
    });
    return result({ flowId }, ctx.kernel.head);
  },
  'mcp.authFlow': ({ flowId, streamId }, ctx) => auth(ctx, flowId, true).events.read(ctx, streamId),
  'mcp.confirmAuthIssuer': ({ flowId }, ctx) => {
    const { events } = auth(ctx, flowId);
    if (events.entries.at(-1)?.state !== 'confirming-issuer') fail('mcp.oauth_state_mismatch');
    events.append({ state: 'registering' }, { state: 'needs-client', issuerOrigin });
    return result(ok, ctx.kernel.head);
  },
  'mcp.provideAuthClient': ({ flowId, clientId, secretFormId }, ctx) => {
    const { events, serverId } = auth(ctx, flowId);
    if (events.entries.at(-1)?.state !== 'needs-client' || !clientId.trim())
      fail('mcp.oauth_state_mismatch');
    if (secretFormId) privateForm(ctx, secretFormId, 'mcp', flowId).claimed = true;
    events.append({ state: 'awaiting-browser' }, { state: 'exchanging' }, { state: 'completed' });
    events.finish();
    const row = ctx.state.connections.servers.get(serverId);
    if (row) {
      delete row.view.attention;
      delete row.view.error;
      row.view.status = 'stopped';
      change(ctx, row);
    }
    return result(ok, ctx.kernel.head);
  },
  'mcp.cancelAuth': ({ flowId }, ctx) => {
    const { events } = auth(ctx, flowId);
    events.append({ state: 'cancelled' });
    events.finish();
    return result(ok, ctx.kernel.head);
  },
} satisfies Handlers;
