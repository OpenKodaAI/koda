import { createHash } from 'node:crypto';
import * as z from 'zod';
import { isOpenableExternalUrl } from '@koda/contracts/security/external-url';
import { KodaError } from '../../kernel';
import {
  endpoint,
  invalid,
  parseResponse,
  type AuthorizationIO,
  type Discovery,
  type Metadata,
} from './discovery';
import { indicator, isGraph, permissions } from './microsoft';

const token = z
  .string()
  .regex(/^[A-Za-z0-9._~+/-]+=*$/)
  .max(65536);
const registration = z.object({
  client_id: z.string().min(1).max(2048),
  registration_client_uri: z.string().max(8192).optional(),
  registration_access_token: token.optional(),
  token_endpoint_auth_method: z.literal('none').optional(),
  redirect_uris: z.array(z.string()).optional(),
});
export async function register(io: AuthorizationIO, url: string, redirects: string[]) {
  const response = await io.send(
    new Request(endpoint(url), {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        client_name: 'Koda',
        grant_types: ['authorization_code', 'refresh_token'],
        response_types: ['code'],
        token_endpoint_auth_method: 'none',
        redirect_uris: redirects,
      }),
    }),
  );
  const result = await parseResponse(response, registration);
  if (
    result.redirect_uris &&
    (redirects.length !== result.redirect_uris.length ||
      !redirects.every((uri) => result.redirect_uris?.includes(uri)))
  )
    throw invalid();
  if (result.registration_client_uri) await io.check(endpoint(result.registration_client_uri).href);
  return result;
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
    ...indicator(d.resource),
    code_challenge_method: 'S256',
    code_challenge: createHash('sha256').update(input.verifier).digest('base64url'),
  };
  for (const [name, value] of Object.entries(fields)) params.set(name, value);
  if (d.scope) params.set('scope', d.scope);
  if (!isOpenableExternalUrl(url.href, 'server')) throw invalid();
  return url;
}
export function callbackCode(params: URLSearchParams, metadata: Metadata) {
  const issuers = params.getAll('iss');
  if (
    (issuers.length || metadata.authorization_response_iss_parameter_supported) &&
    (issuers.length !== 1 || issuers[0] !== metadata.issuer)
  )
    throw new KodaError('mcp.oauth_issuer_mismatch');
  const codes = params.getAll('code');
  if (params.has('error')) {
    if (
      !codes.length &&
      params.getAll('error').length === 1 &&
      params.get('error') === 'access_denied'
    )
      return null;
    throw invalid();
  }
  const code = z.string().min(1).max(8192).safeParse(codes[0]);
  if (codes.length !== 1 || !code.success) throw invalid();
  return code.data;
}
const tokens = z.object({
  access_token: token,
  refresh_token: z.string().min(1).max(65536).optional(),
  token_type: z.string().regex(/^Bearer$/i),
  scope: z.string().max(8192).optional(),
  expires_in: z.int().positive().max(2147483647).optional(),
});
export type Tokens = z.infer<typeof tokens>;
const claims = z.object({ aud: z.union([z.string(), z.array(z.string())]), iss: z.string() });
export async function readTokens(
  response: Response,
  resource: string,
  issuer: string,
): Promise<Tokens> {
  const data = await parseResponse(response, tokens);
  if (isGraph(resource))
    return data.scope === undefined ? data : { ...data, scope: permissions(data.scope) };
  const parts = data.access_token.split('.');
  if (parts.length === 3) {
    const mismatch = new KodaError('mcp.oauth_audience_mismatch');
    let jwt: unknown;
    try {
      jwt = JSON.parse(Buffer.from(parts[1] ?? '', 'base64url').toString('utf8'));
    } catch {
      throw mismatch;
    }
    const parsed = claims.safeParse(jwt);
    if (
      !parsed.success ||
      parsed.data.iss !== issuer ||
      ![parsed.data.aud].flat().includes(resource)
    )
      throw mismatch;
  }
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
