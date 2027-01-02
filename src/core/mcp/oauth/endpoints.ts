import { isOpenableExternalUrl } from '@koda/contracts/security/external-url';
import type { McpAuthTarget } from '../ports';
import type { Channel } from './channel';
import { discover, endpoint, invalid, issuerMetadata, type Discovery } from './discovery';
import type { OAuthMethod } from './ports';

/** The grant is for an MCP server, and not for the API of the vendor. */
export function servesMcp(
  { kind, native }: NonNullable<McpAuthTarget['entry']>,
  type: OAuthMethod['type'],
) {
  return type === 'oauth-mcp' || (type === 'byo-oauth' && kind === 'remote-mcp' && !native);
}
/**
 * The endpoints of a catalogue entry are fixed. Its metadata says two things more: where the secret
 * goes, and what the server is called in `resource`. Without an answer the usual ones stay.
 */
async function published(
  io: Channel,
  resource: string,
  method: Exclude<OAuthMethod, { type: 'oauth-mcp' }>,
  mcp: boolean,
) {
  const unknown = { methods: undefined, indicator: mcp ? resource : undefined };
  if (!method.issuer || (!mcp && !(method.type === 'byo-oauth' && method.confidential)))
    return unknown;
  try {
    const found = mcp ? await discover(io, resource, [], method.issuer) : undefined;
    const metadata = found?.metadata ?? (await issuerMetadata(io, method.issuer));
    return {
      methods:
        metadata.token_endpoint === method.tokenUrl
          ? metadata.token_endpoint_auth_methods_supported
          : undefined,
      indicator: found?.indicator,
    };
  } catch {
    io.signal.throwIfAborted();
    return unknown;
  }
}
export async function descriptor(
  io: Channel,
  resource: string,
  scopes: string[],
  stepUp: boolean,
  target: McpAuthTarget,
  method?: OAuthMethod,
): Promise<Discovery> {
  if (method && method.type !== 'oauth-mcp' && method.authorizeUrl && method.tokenUrl) {
    if (!isOpenableExternalUrl(method.authorizeUrl, 'server')) throw invalid();
    await io.check(method.authorizeUrl);
    await io.check(method.tokenUrl);
    if (method.revokeUrl) await io.check(method.revokeUrl);
    const mcp = !!target.entry && servesMcp(target.entry, method.type);
    const { methods, indicator } = await published(io, resource, method, mcp);
    return {
      resource,
      indicator,
      scope: scopes.join(' '),
      extra: method.extraParams,
      assumedIssuer: !method.issuer,
      metadata: {
        issuer: method.issuer ?? endpoint(method.authorizeUrl).origin,
        authorization_endpoint: method.authorizeUrl,
        token_endpoint: method.tokenUrl,
        revocation_endpoint: method.revokeUrl,
        token_endpoint_auth_methods_supported: methods,
      },
    };
  }
  const d = await discover(io, resource, scopes, method?.issuer, io.privateUrl);
  if (stepUp) d.scope = [...new Set([...scopes, ...d.scope.split(' ')].filter(Boolean))].join(' ');
  return d;
}
