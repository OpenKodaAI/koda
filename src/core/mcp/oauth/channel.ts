import { isKodaError, KodaError } from '../../kernel';
import type { OAuthPolicy } from '../../provider-net';
import type { McpAuthTarget } from '../ports';
import { endpoint, type AuthorizationIO } from './discovery';
import type { Flow } from './flow';
import type { McpAuthorizationDeps } from './ports';

export interface Channel extends AuthorizationIO {
  policy: OAuthPolicy;
  signal: AbortSignal;
  configHash: string | null;
  privateUrl: boolean;
}
export async function channel(
  deps: McpAuthorizationDeps,
  target: McpAuthTarget,
  flow: Flow,
): Promise<Channel> {
  const origin = endpoint(target.resource).origin;
  const serverId = 'serverId' in target.owner ? target.owner.serverId : undefined;
  const server = serverId ? await deps.oauthServer(serverId) : undefined;
  if (server && endpoint(server.resource).href !== endpoint(target.resource).href)
    throw new KodaError('mcp.oauth_resource_mismatch');
  const policy: OAuthPolicy = {
    kind: 'mcp-oauth',
    serverOrigin: server ? origin : undefined,
    allowedOrigins: [...(server?.allowedOrigins ?? [])],
  };
  async function guarded<T>(raw: string, send: () => Promise<T>) {
    flow.signal.throwIfAborted();
    try {
      return await send();
    } catch (error) {
      const issuerOrigin = endpoint(raw).origin;
      if (
        !serverId ||
        !io.configHash ||
        !isKodaError(error) ||
        error.code !== 'net.ssrf_blocked' ||
        error.detail !== 'private_origin' ||
        policy.allowedOrigins.includes(issuerOrigin)
      )
        throw error;
      await flow.wait({
        state: 'confirming-issuer',
        reason: 'private_origin',
        serverOrigin: origin,
        issuerOrigin,
      });
      flow.signal.throwIfAborted();
      io.configHash = await deps.confirmOAuthOrigin(serverId, io.configHash, issuerOrigin);
      policy.allowedOrigins = [...policy.allowedOrigins, issuerOrigin];
      flow.notify({ state: 'discovering' });
      flow.signal.throwIfAborted();
      return send();
    }
  }
  const io: Channel = {
    policy,
    signal: flow.signal,
    configHash: server?.configHash ?? null,
    privateUrl:
      !!serverId &&
      !!deps.db.conn
        .prepare('SELECT 1 FROM mcp_servers WHERE id=? AND url_ref IS NOT NULL')
        .get(serverId),
    check: (raw) => guarded(raw, () => deps.net.checkOAuth(raw, policy, flow.signal)),
    async send(request) {
      await io.check(request.url);
      return deps.net.send(new Request(request, { signal: flow.signal }), policy);
    },
  };
  return io;
}
