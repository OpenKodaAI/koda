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
/** Two spellings of one identifier: vendors list an issuer with and without its last slash. */
export function sameIssuer(a: string, b: string) {
  return a.replace(/\/$/, '') === b.replace(/\/$/, '');
}
const field = z.string().min(1).max(8192);
/** A vendor that has nothing to say about an optional field also says it with `null`. */
export function maybe<T>(schema: z.ZodType<T>) {
  return schema.nullish().transform((value) => value ?? undefined);
}
const scopeList = maybe(z.array(field).max(4096));
const prm = z.object({
  resource: field,
  authorization_servers: z.array(field).min(1).max(64),
  scopes_supported: scopeList,
});
const as = z.object({
  issuer: field,
  authorization_endpoint: field,
  token_endpoint: field,
  registration_endpoint: maybe(field),
  revocation_endpoint: maybe(field),
  code_challenge_methods_supported: maybe(z.array(field)),
  client_id_metadata_document_supported: maybe(z.boolean()),
  authorization_response_iss_parameter_supported: maybe(z.boolean()),
  token_endpoint_auth_methods_supported: maybe(z.array(field)),
  grant_types_supported: maybe(z.array(field)),
  scopes_supported: scopeList,
});
export type Metadata = Partial<z.infer<typeof as>> &
  Pick<z.infer<typeof as>, 'issuer' | 'authorization_endpoint' | 'token_endpoint'>;
export interface Discovery {
  privateUrl?: string | undefined;
  /** The address that the grant is for. */
  resource: string;
  /** What the vendor calls that address in `resource` (RFC 8707). An API outside MCP has none. */
  indicator?: string | undefined;
  scope: string;
  metadata: Metadata;
  /** The catalogue names no issuer, so `metadata.issuer` is the origin of the sign-in page. */
  assumedIssuer?: boolean | undefined;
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
/** The first place that has a readable document. Vendors answer the others in every way there is. */
async function lookup<T>(io: AuthorizationIO, urls: string[], schema: z.ZodType<T>) {
  let down = false;
  for (const raw of new Set(urls)) {
    const response = await io.send(
      new Request(endpoint(raw), { headers: { accept: 'application/json' } }),
    );
    if (response.ok) {
      const document = schema.safeParse(await response.json().catch(() => null)).data;
      if (document) return document;
      continue;
    }
    await response.body?.cancel();
    down ||= response.status >= 500;
  }
  throw down ? new KodaError('net.unreachable') : invalid();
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
export async function issuerMetadata(io: AuthorizationIO, issuer: string) {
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
  if (!sameIssuer(metadata.issuer, issuer)) throw new KodaError('mcp.oauth_issuer_mismatch');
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
const renewal = 'offline_access';
/**
 * What the server asked for, else what Koda needs of what there is, else all that the server says it
 * is used with. Some vendors refuse a request without a scope, and others then give no access.
 */
function scopeFor(
  asked: string | undefined,
  needed: readonly string[],
  offered: readonly string[],
  metadata: Metadata,
) {
  const common = needed.filter((s) => offered.includes(s));
  const scopes = new Set(asked?.split(' ').filter(Boolean) ?? (common.length ? common : offered));
  const renews = offered.includes(renewal) || metadata.scopes_supported?.includes(renewal);
  if (scopes.size && renews) scopes.add(renewal);
  return [...scopes].join(' ');
}
/** The issuer of the catalogue, or one on the very origin that the token is for (a region). */
function issuerFor(listed: readonly string[], server: URL, bound: string | undefined) {
  if (!bound) return listed[0];
  return (
    listed.find((issuer) => sameIssuer(issuer, bound)) ??
    listed.find((issuer) => URL.parse(issuer)?.origin === server.origin)
  );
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
    [...(explicit ? [explicit] : []), ...(privateUrl ? [] : [well + url.pathname]), well],
    prm,
  );
  if (!resourceMatches(doc.resource, url.href)) throw new KodaError('mcp.oauth_resource_mismatch');
  const issuer = issuerFor(doc.authorization_servers, url, boundIssuer);
  if (!issuer) throw new KodaError('mcp.oauth_issuer_mismatch');
  const metadata = await issuerMetadata(io, issuer);
  const resourceUrl = privateUrl ? url.origin + '/' : url.href;
  return {
    resource: resourceUrl,
    indicator: privateUrl ? resourceUrl : endpoint(doc.resource).href,
    privateUrl: privateUrl ? url.href : undefined,
    scope: scopeFor(scope, scopes, doc.scopes_supported ?? [], metadata),
    metadata,
  };
}
