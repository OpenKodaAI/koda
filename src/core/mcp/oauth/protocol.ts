import { createHash } from 'node:crypto';
import * as z from 'zod';
import { isOpenableExternalUrl } from '@koda/contracts/security/external-url';
import { KodaError } from '../../kernel';
import { duringStep, refused, type FailedStep } from './failure';
import {
  endpoint,
  invalid,
  maybe,
  sameIssuer,
  type AuthorizationIO,
  type Discovery,
} from './discovery';

/**
 * A credential goes into a header, so it is visible ASCII. What the vendor puts into it is the
 * vendor's business: the servers on Cloudflare issue `user:grant:secret`.
 */
const token = z
  .string()
  .regex(/^[\x21-\x7e]+$/)
  .max(65536);
const registration = z.object({
  client_id: z.string().min(1).max(2048),
  client_secret: maybe(token),
  client_secret_expires_at: maybe(z.coerce.number().int().nonnegative()),
  registration_client_uri: maybe(z.string().max(8192)),
  registration_access_token: maybe(token),
  token_endpoint_auth_method: maybe(z.string().max(256)),
  redirect_uris: maybe(z.array(z.string())),
});
const failure = z.object({ error: z.string().max(256) });
function byStatus(status: number) {
  if (status === 429) return 'temporarily_unavailable';
  return status >= 500 ? 'server_error' : undefined;
}
/** The body of an answer, or what the vendor says against it. Some say it with status 200. */
async function answer<T>(response: Response, schema: z.ZodType<T>, step: FailedStep) {
  const body: unknown = await response.json().catch(() => null);
  const refusal = failure.safeParse(body).data;
  if (!response.ok || refusal) throw refused(step, byStatus(response.status) ?? refusal?.error);
  const parsed = schema.safeParse(body);
  if (!parsed.success) throw refused(step, 'unreadable');
  return parsed.data;
}

/** How a client with a secret shows it: in the body only where nothing else is taken. */
export function secretInBody(methods: readonly string[] | undefined) {
  return !!methods?.includes('client_secret_post') && !methods.includes('client_secret_basic');
}
function registrationMethod(methods: readonly string[] | undefined) {
  if (!methods?.length || methods.includes('none')) return 'none';
  return secretInBody(methods) ? 'client_secret_post' : 'client_secret_basic';
}
export async function register(
  io: AuthorizationIO,
  url: string,
  redirects: string[],
  d: Pick<Discovery, 'metadata' | 'scope'>,
) {
  const { token_endpoint_auth_methods_supported: methods, grant_types_supported: grants } =
    d.metadata;
  const method = registrationMethod(methods);
  const response = await io
    .send(
      new Request(endpoint(url), {
        method: 'POST',
        headers: { 'content-type': 'application/json', accept: 'application/json' },
        body: JSON.stringify({
          client_name: 'Koda',
          grant_types: [
            'authorization_code',
            ...(!grants || grants.includes('refresh_token') ? ['refresh_token'] : []),
          ],
          response_types: ['code'],
          token_endpoint_auth_method: method,
          redirect_uris: redirects,
          ...(d.scope ? { scope: d.scope } : {}),
        }),
      }),
    )
    .catch((error: unknown) => {
      throw duringStep('mcp.oauth_registration_failed', error);
    });
  const result = await answer(response, registration, 'mcp.oauth_registration_failed');
  if (result.redirect_uris?.length && !redirects.every((u) => result.redirect_uris?.includes(u)))
    throw refused('mcp.oauth_registration_failed', 'invalid_redirect_uri');
  const agreed = result.token_endpoint_auth_method ?? method;
  // Koda has no key to sign with. Such a client could never use its registration.
  if (!['none', 'client_secret_post', 'client_secret_basic'].includes(agreed))
    throw refused('mcp.oauth_registration_failed', 'invalid_client_metadata');
  if (agreed !== 'none' && !result.client_secret)
    throw refused('mcp.oauth_registration_failed', 'unreadable');
  return {
    client_id: result.client_id,
    secret: agreed === 'none' ? undefined : result.client_secret,
    post: agreed === 'client_secret_post',
    secretExpiresAt: result.client_secret_expires_at || undefined,
    management: await managed(io, result.registration_client_uri, result.registration_access_token),
  };
}
/** Where the registration can be deleted later. An address that may not be called is not kept. */
async function managed(io: AuthorizationIO, uri: string | undefined, access: string | undefined) {
  if (!uri || !access) return undefined;
  try {
    await io.check(endpoint(uri).href);
    return { uri, token: access };
  } catch {
    return undefined;
  }
}

export function authorizationUrl(
  d: Discovery,
  input: { clientId: string; redirect: string; verifier: string; state: string },
) {
  const url = endpoint(d.metadata.authorization_endpoint);
  const params = url.searchParams;
  for (const [name, value] of Object.entries(d.extra ?? {})) params.set(name, value);
  params.delete('scope');
  const fields = {
    client_id: input.clientId,
    redirect_uri: input.redirect,
    state: input.state,
    response_type: 'code',
    code_challenge_method: 'S256',
    code_challenge: createHash('sha256').update(input.verifier).digest('base64url'),
  };
  for (const [name, value] of Object.entries(fields)) params.set(name, value);
  if (d.indicator) params.set('resource', d.indicator);
  if (d.scope) params.set('scope', d.scope);
  if (!isOpenableExternalUrl(url.href, 'server')) throw invalid();
  return url;
}
/** The code, or `null` when the person said no. */
export function callbackCode(
  params: URLSearchParams,
  { metadata, assumedIssuer }: Pick<Discovery, 'metadata' | 'assumedIssuer'>,
) {
  const issuers = params.getAll('iss');
  // An entry without an issuer is known by its sign-in page alone, so the origin is what has to fit.
  const expected = (raw: string) =>
    assumedIssuer ? URL.parse(raw)?.origin === metadata.issuer : sameIssuer(raw, metadata.issuer);
  if (
    (issuers.length || metadata.authorization_response_iss_parameter_supported) &&
    (issuers.length !== 1 || !expected(issuers[0] ?? ''))
  )
    throw new KodaError('mcp.oauth_issuer_mismatch');
  const codes = params.getAll('code');
  const errors = params.getAll('error');
  if (errors.length) {
    if (codes.length || errors.length > 1) throw invalid();
    if (errors[0] === 'access_denied') return null;
    throw refused('mcp.oauth_refused', errors[0]);
  }
  const code = z.string().min(1).max(8192).safeParse(codes[0]);
  if (codes.length !== 1 || !code.success) throw invalid();
  return code.data;
}
const tokens = z.object({
  access_token: token,
  refresh_token: maybe(z.string().min(1).max(65536)),
  // Airtable documents "Bearer " with a space, and RFC 6749 leaves the case open.
  token_type: maybe(z.string().regex(/^\s*Bearer\s*$/i)),
  // RFC 6749 separates with spaces. GitHub separates with commas.
  scope: maybe(z.union([z.string().max(65536), z.array(z.string()).max(4096)])).transform((value) =>
    (typeof value === 'string' ? value.split(/[\s,]+/) : value)?.filter(Boolean).join(' '),
  ),
  // Zero and less say nothing about a token that was issued a moment ago.
  expires_in: maybe(z.coerce.number().min(1).max(2147483647).transform(Math.floor)).catch(
    undefined,
  ),
});
export type Tokens = z.infer<typeof tokens>;
/** For whom a token of a server outside the catalogue has to be. */
export interface Audience {
  issuer: string;
  /** The names of the one server that the token is for. */
  resources: readonly string[];
}
const claims = z.object({
  aud: maybe(z.union([z.string(), z.array(z.string())])),
  iss: maybe(z.string()),
});
function payload(accessToken: string) {
  const parts = accessToken.split('.');
  if (parts.length !== 3) return;
  try {
    return claims.safeParse(JSON.parse(Buffer.from(parts[1] ?? '', 'base64url').toString('utf8')))
      .data;
  } catch {
    // Three parts alone do not make a JWT. This one is opaque, as most tokens are.
    return;
  }
}
/**
 * RFC 9068 and the MCP specification have the server check the audience. Koda looks as well when
 * nobody reviewed the server, so that it does not get a token that says it is for another one. A
 * token that says nothing is as good as an opaque one. An entry of the catalogue pins the issuer,
 * the endpoints and the server, and its vendor is free to put into a token what it likes.
 */
function checkAudience(accessToken: string, { issuer, resources }: Audience) {
  const found = payload(accessToken);
  if (!found) return;
  const audiences = found.aud === undefined ? undefined : [found.aud].flat();
  if (
    (found.iss !== undefined && !sameIssuer(found.iss, issuer)) ||
    (audiences && !audiences.some((a) => resources.some((resource) => sameIssuer(a, resource))))
  )
    throw new KodaError('mcp.oauth_audience_mismatch');
}
export async function readTokens(response: Response, audience?: Audience): Promise<Tokens> {
  const data = await answer(response, tokens, 'mcp.oauth_exchange_failed');
  if (audience) checkAudience(data.access_token, audience);
  return data;
}

export function formRequest(
  url: string,
  fields: Record<string, string>,
  secret?: string,
  post = false,
) {
  const headers = new Headers({ accept: 'application/json' });
  const body = new URLSearchParams(fields);
  if (secret) {
    if (post) body.set('client_secret', secret);
    else {
      const encode = (s: string) => new URLSearchParams({ x: s }).toString().slice(2);
      headers.set(
        'authorization',
        'Basic ' +
          Buffer.from(encode(fields.client_id ?? '') + ':' + encode(secret)).toString('base64'),
      );
      body.delete('client_id');
    }
  }
  return new Request(endpoint(url), { method: 'POST', body, headers });
}
