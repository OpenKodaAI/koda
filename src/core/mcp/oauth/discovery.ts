import * as z from 'zod';
import { getDomain } from 'tldts';
import { isOpenableExternalUrl } from '@koda/contracts/security/external-url';
import { KodaError } from '../../kernel';

export interface AuthorizationIO {
  send(request: Request): Promise<Response>;
  check(url: string): Promise<void>;
}
export function invalid() {
  return new KodaError('mcp.oauth_metadata_invalid');
}
export function endpoint(raw: string) {
  const url = URL.parse(raw);
  if (!url || !isOpenableExternalUrl(raw, 'server') || raw.includes('#'))
    throw new KodaError('net.ssrf_blocked');
  return url;
}
export function resourceMatches(base: string, target: string) {
  const a = endpoint(base),
    b = endpoint(target);
  const unsafe = /%(?:2f|5c|25|00)/i;
  return (
    a.origin === b.origin &&
    (!a.search || a.search === b.search) &&
    !unsafe.test(b.pathname) &&
    (b.pathname === a.pathname || b.pathname.startsWith(a.pathname.replace(/\/$/, '') + '/'))
  );
}
export function sameSite(a: string, b: string) {
  const site = (raw: string) => {
    const host = endpoint(raw).hostname;
    return getDomain(host, { allowPrivateDomains: true }) ?? host;
  };
  return site(a) === site(b);
}
const field = z.string().min(1).max(8192);
const prm = z.object({
  resource: field,
  authorization_servers: z.array(field).min(1).max(64),
  scopes_supported: z.array(field).max(256).optional(),
});
const as = z.object({
  issuer: field,
  authorization_endpoint: field,
  token_endpoint: field,
  registration_endpoint: field.optional(),
  revocation_endpoint: field.optional(),
  code_challenge_methods_supported: z.array(field).optional(),
  client_id_metadata_document_supported: z.boolean().optional(),
  authorization_response_iss_parameter_supported: z.boolean().optional(),
  token_endpoint_auth_methods_supported: z.array(field).optional(),
});
export type Metadata = z.infer<typeof as>;
export interface Discovery {
  privateUrl?: string | undefined;
  resource: string;
  scope: string;
  metadata: Metadata;
  extra?: Record<string, string> | undefined;
}
export async function parseResponse<T>(response: Response, schema: z.ZodType<T>): Promise<T> {
  if (!response.ok) {
    await response.body?.cancel();
    throw invalid();
  }
  const parsed = schema.safeParse(await response.json().catch(() => null));
  if (!parsed.success) throw invalid();
  return parsed.data;
}
async function lookup<T>(io: AuthorizationIO, urls: string[], schema: z.ZodType<T>) {
  for (const raw of new Set(urls)) {
    const response = await io.send(
      new Request(endpoint(raw), { headers: { accept: 'application/json' } }),
    );
    if (response.status === 404) {
      await response.body?.cancel();
      continue;
    }
    return parseResponse(response, schema);
  }
  throw invalid();
}
async function challenge(io: AuthorizationIO, resource: string) {
  const result = await io.send(
    new Request(resource, { headers: { accept: 'application/json, text/event-stream' } }),
  );
  const value = result.status === 401 ? (result.headers.get('www-authenticate') ?? '') : '';
  await result.body?.cancel();
  const attr = (name: string) =>
    new RegExp('(?:^|[, ])' + name + '\\s*=\\s*"([^"]+)"', 'i').exec(value)?.[1];
  return { url: attr('resource_metadata'), scope: attr('scope') };
}
async function issuerMetadata(io: AuthorizationIO, issuer: string) {
  const base = endpoint(issuer);
  if (base.search) throw invalid();
  const suffix = base.pathname === '/' ? '' : base.pathname.replace(/\/$/, '');
  const root = base.origin + '/.well-known/';
  const metadata = await lookup(
    io,
    [
      root + 'oauth-authorization-server' + suffix,
      root + 'openid-configuration' + suffix,
      base.origin + suffix + '/.well-known/openid-configuration',
    ],
    as,
  );
  if (metadata.issuer !== issuer) throw new KodaError('mcp.oauth_issuer_mismatch');
  if (!metadata.code_challenge_methods_supported?.includes('S256'))
    throw new KodaError('mcp.oauth_pkce_unsupported');
  if (!isOpenableExternalUrl(metadata.authorization_endpoint, 'server')) throw invalid();
  for (const raw of [
    metadata.authorization_endpoint,
    metadata.token_endpoint,
    metadata.registration_endpoint,
    metadata.revocation_endpoint,
  ]) {
    if (raw) await io.check(endpoint(raw).href);
  }
  return metadata;
}
export async function discover(
  io: AuthorizationIO,
  resource: string,
  scopes: readonly string[],
  boundIssuer?: string,
  privateUrl = false,
): Promise<Discovery> {
  const url = endpoint(resource);
  const { url: explicit, scope } = await challenge(io, url.href);
  const well = url.origin + '/.well-known/oauth-protected-resource';
  const doc = await lookup(
    io,
    explicit ? [explicit] : privateUrl ? [well] : [well + url.pathname, well],
    prm,
  );
  if (!resourceMatches(doc.resource, url.href)) throw new KodaError('mcp.oauth_resource_mismatch');
  const issuer = boundIssuer ?? doc.authorization_servers[0];
  if (!issuer || !doc.authorization_servers.includes(issuer))
    throw new KodaError('mcp.oauth_issuer_mismatch');
  const metadata = await issuerMetadata(io, issuer);
  const requested = scopes.filter((s) => doc.scopes_supported?.includes(s));
  return {
    resource: privateUrl ? url.origin + '/' : url.href,
    privateUrl: privateUrl ? url.href : undefined,
    scope: scope ?? requested.join(' '),
    metadata,
  };
}
