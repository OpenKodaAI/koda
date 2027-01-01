import { KnownErrorCodeSchema } from '@koda/contracts/schemas/error';
import * as z from 'zod';
import { isOpenableExternalUrl } from '@koda/contracts/security/external-url';
import type { McpAuthEvent } from '@koda/contracts/entities/connection-flows';
import type { ConnectionOptions } from '@koda/contracts/entities/integrations';
import type { DeviceMethod, McpAuthTarget, OAuthMethod } from '../../mcp';
import { KodaError, toIso, Waker } from '../../kernel';
import type { IntegrationAccountDeps } from './ports';
import { type Connection, unavailable } from './flow';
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

const challenge = z.object({
  device_code: z.string().min(1).max(8192),
  user_code: z.string().min(1).max(128),
  verification_uri: z.string().max(8192),
  verification_uri_complete: z.string().max(8192).optional(),
  interval: z.int().positive().optional(),
  expires_in: z.int().positive().max(86400),
});
const pending = z.object({ error: z.enum(['authorization_pending', 'slow_down']) });
async function verifiedChallenge(response: Response) {
  if (!response.ok) {
    await response.body?.cancel();
    throw unavailable();
  }
  const code = challenge.parse(await response.json());
  if (code.user_code.includes(code.device_code)) throw unavailable();
  for (const uri of [code.verification_uri, code.verification_uri_complete]) {
    if (uri && decodeURIComponent(uri).includes(code.device_code)) throw unavailable();
    if (uri !== undefined && !isOpenableExternalUrl(uri, 'server'))
      throw new KodaError('net.blocked_scheme');
  }
  return code;
}
async function device(
  d: IntegrationAccountDeps,
  target: McpAuthTarget,
  m: DeviceMethod,
  flow: Connection,
) {
  if (!m.clientId) throw unavailable();
  const { signal } = flow;
  const send = (url: string, fields: Record<string, string>) =>
    d.net.send(
      new Request(url, {
        method: 'POST',
        signal,
        body: new URLSearchParams(fields),
        headers: { accept: 'application/json' },
      }),
      { kind: 'mcp-oauth', allowedOrigins: [] },
    );
  const response = await send(m.deviceUrl, {
    client_id: m.clientId,
    scope: (target.scopes ?? []).join(' '),
  });
  const code = await verifiedChallenge(response);
  const deadline = d.clock.now() + code.expires_in * 1000;
  flow.emit({
    state: 'awaiting-user',
    deviceCode: {
      userCode: code.user_code,
      verificationUri: code.verification_uri_complete ?? code.verification_uri,
      expiresAt: toIso(deadline),
    },
  });
  const waker = new Waker<'poll'>(d.clock);
  let interval = Math.max(5, code.interval ?? 5) * 1000;
  while (await waker.sleep(Math.min(interval, Math.max(0, deadline - d.clock.now())), signal)) {
    if (d.clock.now() >= deadline) break;
    const result = await send(m.tokenUrl, {
      client_id: m.clientId,
      device_code: code.device_code,
      grant_type: 'urn:ietf:params:oauth:grant-type:device_code',
    });
    const status = pending.safeParse(
      await result
        .clone()
        .json()
        .catch(() => null),
    ).data;
    signal.throwIfAborted();
    if (!status) {
      flow.emit({ state: 'exchanging' });
      return d.auth.stageDevice(target, m, result, { ...flow.caller, signal });
    }
    await result.body?.cancel();
    if (status.error === 'slow_down') interval += 5000;
  }
  throw new KodaError('mcp.auth_required');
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
    case 'failed':
      throw new KodaError(KnownErrorCodeSchema.parse(event.error.code));
    case 'cancelled':
      flow.cancel();
      break;
    case 'denied':
    case 'timed-out':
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
