import { KodaError } from '../../kernel';
import { endpoint, invalid } from './discovery';
import { readTokens } from './protocol';
import { checkTarget } from './authorize';
import type { DeviceMethod, McpAuthorizationDeps } from './ports';
import type { clients } from './clients';
import type { grants } from './grants';
import type { McpAuthTarget } from '../ports';
import type { Flow } from './flow';

export async function device(
  deps: McpAuthorizationDeps,
  registry: ReturnType<typeof clients>,
  store: ReturnType<typeof grants>['store'],
  flow: Flow,
  target: McpAuthTarget,
  method: DeviceMethod,
  response: Response,
) {
  checkTarget(target, method);
  if (!method.clientId || !target.entry) throw invalid();
  const resource = endpoint(target.resource).href;
  const issuer = method.issuer ?? endpoint(method.tokenUrl).origin;
  const policy = { kind: 'mcp-oauth' as const, allowedOrigins: [] };
  for (const url of [method.tokenUrl, method.revokeUrl])
    if (url) await deps.net.checkOAuth(url, policy, flow.signal);
  const tokens = await readTokens(response, resource, issuer);
  flow.signal.throwIfAborted();
  const client = registry.preRegistered(issuer, method.clientId);
  try {
    const d = {
      resource,
      metadata: {
        issuer,
        token_endpoint: method.tokenUrl,
        authorization_endpoint: method.deviceUrl,
        revocation_endpoint: method.revokeUrl,
      },
      scope: (target.scopes ?? method.scopes ?? []).join(' '),
    };
    const grant = await store.prepare(target.owner, d, client, policy, tokens, target.entry.id);
    return { client, grant, ephemeral: false };
  } catch {
    await registry.release(client);
    throw new KodaError('mcp.auth_required');
  }
}
