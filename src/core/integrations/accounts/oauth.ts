import { KnownErrorCodeSchema } from '@koda/contracts/schemas/error';
import type { McpAuthEvent } from '@koda/contracts/entities/connection-flows';
import type { ConnectionOptions } from '@koda/contracts/entities/integrations';
import type { DeviceMethod, McpAuthTarget, OAuthMethod } from '../../mcp';
import { KodaError } from '../../kernel';
import { carried } from '../../mcp';
import { device } from './device';
import type { IntegrationAccountDeps } from './ports';
import type { Connection } from './flow';
import type { Draft } from './credentials';

export function authorizationTarget(
  d: IntegrationAccountDeps,
  { entry, ctx, target }: Draft,
  method: OAuthMethod | DeviceMethod,
): McpAuthTarget {
  return {
    resource: target.resource,
    entry,
    owner: { accountId: ctx.accountId },
    scopes: [...new Set([...(method.scopes ?? []), ...d.policy.requestedScopes(entry.id)])],
  };
}

export function bearer(headers: Headers) {
  const value = headers.get('authorization');
  if (!value?.startsWith('Bearer ')) throw new KodaError('mcp.auth_required');
  return value.slice(7);
}
async function eventState(
  d: IntegrationAccountDeps,
  flow: Connection,
  flowId: string,
  event: McpAuthEvent,
  input: ConnectionOptions,
) {
  switch (event.state) {
    case 'needs-client':
      if (input.clientId)
        await d.auth.provideAuthClient(
          { flowId, clientId: input.clientId, secretFormId: input.secretFormId },
          flow.caller,
        );
      else flow.emit({ state: 'needs-client', authFlowId: flowId });
      break;
    case 'awaiting-browser':
      flow.emit({ state: 'awaiting-user' });
      break;
    case 'exchanging':
      flow.emit({ state: 'exchanging' });
      break;
    case 'failed': {
      const { code, message } = event.error;
      const params = message.params ?? {};
      throw carried(
        new KodaError(KnownErrorCodeSchema.parse(code), { params }),
        'mcp.auth_required',
      );
    }
    case 'cancelled':
      flow.cancel();
      break;
    case 'denied':
      throw new KodaError('mcp.oauth_denied');
    case 'timed-out':
      throw new KodaError('mcp.oauth_timed_out');
    case 'confirming-issuer':
      throw new KodaError('mcp.auth_required');
  }
}
export async function authorize(
  d: IntegrationAccountDeps,
  target: McpAuthTarget,
  m: OAuthMethod | DeviceMethod,
  flow: Connection,
  input: ConnectionOptions,
) {
  const caller = { ...flow.caller, signal: flow.signal };
  if (m.type !== 'device') flow.emit({ state: 'opening-browser' });
  const { flowId } = await (m.type === 'device'
    ? device(d, target, m, flow)
    : d.auth.authorizeAccount(target, m, caller));
  try {
    flow.signal.throwIfAborted();
    for await (const frame of await d.auth.authFlow({ flowId }, caller)) {
      if (frame.type !== 'items') continue;
      for (const event of frame.items) {
        if (event.state === 'completed')
          return { flowId, token: bearer(d.auth.pendingHeaders(flowId, target.resource, caller)) };
        await eventState(d, flow, flowId, event, input);
      }
    }
    throw new KodaError('mcp.auth_required');
  } catch (error) {
    await d.auth.cancelAuth({ flowId }, { ...flow.caller, signal: undefined });
    throw error;
  }
}
