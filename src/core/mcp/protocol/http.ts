import * as z from 'zod';
import type { FetchLike } from '@modelcontextprotocol/client';
import { isOpenableExternalUrl } from '@koda/contracts/security/external-url';
import { KodaError, isKodaError } from '../../kernel';
import type { ConnectionTransport } from '../../provider-net';
import type { McpAuthorization, McpAuthTarget, McpEndpoint, McpServerPolicy } from '../ports';

export interface HttpAuthority {
  transport: ConnectionTransport;
  headers: McpAuthorization['headers'];
  refresh(target: McpAuthTarget, rejected: Headers, signal?: AbortSignal): Promise<Headers>;
  checkChallenge(target: McpAuthTarget, sent: Headers, status: 401 | 403): boolean;
  stepUp(target: McpAuthTarget): void;
}
const probe = z.object({ method: z.literal('server/discover') });
type Endpoint = Extract<McpEndpoint, { transport: 'http' }>;

export function asEndpoint(value: string) {
  if (!isOpenableExternalUrl(value, 'server')) throw new KodaError('net.blocked_scheme');
  const url = new URL(value);
  if (
    url.hash ||
    (url.protocol === 'http:' && !['127.0.0.1', 'localhost', '[::1]'].includes(url.hostname))
  )
    throw new KodaError('net.blocked_scheme');
  return url;
}

function requestHeaders(init: RequestInit, credentials: Headers) {
  const headers = new Headers(init.headers);
  for (const name of ['authorization', 'cookie', 'proxy-authorization', 'host']) {
    if (headers.has(name)) throw new KodaError('net.blocked_scheme');
  }
  credentials.forEach((value, key) => {
    if (
      [
        'host',
        'cookie',
        'proxy-authorization',
        'content-length',
        'connection',
        'transfer-encoding',
      ].includes(key) ||
      key.startsWith('mcp-')
    )
      throw new KodaError('mcp.invalid_config');
    headers.set(key, value);
  });
  return headers;
}
function challenge(response: Response) {
  const raw = response.headers.get('www-authenticate') ?? '';
  if (
    raw.length > 8192 ||
    !/^Bearer\s/i.test(raw) ||
    !/(?:^|[,\s])error\s*=\s*"?insufficient_scope"?(?=$|\s|,)/i.test(raw)
  )
    return undefined;
  const field = /(?:^|[,\s])scope\s*=\s*"([^"]*)"/i.exec(raw)?.[1] ?? '';
  return [
    ...new Set(field.split(' ').filter((s) => /^[\x21\x23-\x5b\x5d-\x7e]{1,256}$/.test(s))),
  ].slice(0, 256);
}
function discard(response: Response) {
  void response.body?.cancel().catch(() => undefined);
}
/**
 * The question of the newest protocol version comes first, and an older server may answer it with
 * any status: 404, 405 or a crash. That says nothing about the server, so the SDK gets the one
 * answer that makes it go on with `initialize`, whose status then counts.
 */
function unasked(body: unknown, status: number) {
  if (typeof body !== 'string' || !([404, 405].includes(status) || status >= 500)) return false;
  return probe.safeParse(JSON.parse(body)).success;
}
function validate(
  deps: HttpAuthority,
  target: McpAuthTarget,
  response: Response,
  method: string,
  oauth: Headers | undefined,
) {
  if (response.status === 403 && oauth) {
    const scopes = challenge(response);
    if (scopes) {
      discard(response);
      if (deps.checkChallenge(target, oauth, 403)) deps.stepUp({ ...target, scopes });
      throw new KodaError('mcp.auth_required');
    }
  }
  if (response.status === 401) {
    discard(response);
    if (oauth && deps.checkChallenge(target, oauth, 401)) deps.stepUp(target);
    throw new KodaError('mcp.auth_required');
  }
  if (
    response.redirected ||
    (response.status >= 300 && response.status < 400) ||
    (method === 'POST' && [404, 405].includes(response.status))
  ) {
    discard(response);
    throw new KodaError('mcp.transport_unsupported');
  }
  return response;
}

export function boundFetch(
  deps: HttpAuthority,
  policy: McpServerPolicy,
  endpoint: Endpoint,
): FetchLike {
  const url = asEndpoint(endpoint.url);
  const owner = policy.accountId ? { accountId: policy.accountId } : { serverId: policy.serverId };
  const target = { owner, resource: url.href };
  const bound = { ...target, peer: { serverId: policy.serverId, configHash: policy.configHash } };
  async function authorize(signal?: AbortSignal, rejected?: Headers) {
    signal?.throwIfAborted();
    try {
      return await (rejected
        ? deps.refresh(target, rejected, signal)
        : deps.headers(target, signal));
    } catch (error) {
      if (
        !signal?.aborted &&
        isKodaError(error) &&
        ['mcp.auth_required', 'integrations.account_expired'].includes(error.code)
      )
        deps.stepUp(bound);
      throw error;
    }
  }
  return async (input, init = {}) => {
    if (asEndpoint(String(input)).href !== url.href) throw new KodaError('net.blocked_scheme');
    const signal = init.signal ?? undefined;
    const send = (auth: Headers) => {
      const request = new Request(url, {
        ...init,
        redirect: 'error',
        credentials: 'omit',
        headers: requestHeaders(init, auth),
      });
      return deps.transport.send(request, { kind: 'mcp', origin: url.origin });
    };
    try {
      let auth = endpoint.oauth ? await authorize(signal) : endpoint.headers;
      let response = await send(auth);
      if (endpoint.oauth && response.status === 401) {
        discard(response);
        auth = await authorize(signal, auth);
        response = await send(auth);
      }
      if (signal?.aborted) {
        discard(response);
        throw new KodaError('rpc.cancelled');
      }
      if (unasked(init.body, response.status)) {
        discard(response);
        return new Response(null, { status: 400 });
      }
      return validate(
        deps,
        bound,
        response,
        init.method ?? 'GET',
        endpoint.oauth ? auth : undefined,
      );
    } catch (error) {
      if (signal?.aborted) throw new KodaError('rpc.cancelled');
      throw isKodaError(error) ? new KodaError(error.code) : new KodaError('mcp.not_running');
    }
  };
}
