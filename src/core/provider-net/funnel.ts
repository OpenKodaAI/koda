import type { ClientRequest, IncomingMessage } from 'node:http';
import type { BrandAuthStyle } from '@koda/contracts/providers/brands';
import type { SecretRef } from '@koda/contracts/entities/vault';
import { KodaError, isKodaError, type Clock, type CancelTimer } from '../kernel';
import type { SecretStore } from '../secrets';
import { toResponse } from './body';
import { ERROR_BODY_MAX } from './error-map';
import type { MediaDelivery } from './ports';
import type { Egress } from './egress';
import type { RawRequest, ServerWay, Transport } from './transport';
import { checkBaseUrl, cleartextKeyAllowed } from './url-policy';

/**
 * The HTTP funnel (M2 breakdown §3 D item 1; L04 §5.10, §7): the one way provider-net sends a
 * request. Allow-listed hosts only, DNS pinned, `redirect: 'manual'` with same-origin follow only,
 * time to first byte, idle and total timeouts on the injected clock, decoded-body caps, the key
 * resolved from the vault **at send time** and attached only to the credential's own origin.
 */

/** Where the key for a call lives and the only origin it may be sent to (L03 §5.4 binding). */
export interface AuthBinding {
  ref: SecretRef;
  style: BrandAuthStyle;
  origin: string;
}

export interface CallPolicy {
  delivery?: MediaDelivery | undefined;
  auth?: AuthBinding | undefined;
  /** Fixed brand headers (Anthropic's API version). */
  extraHeaders?: Readonly<Record<string, string>> | undefined;
  firstByteMs: number;
  idleMs: number;
  /** Deadline for the whole exchange, body included (connection test, catalogue). */
  totalMs?: number | undefined;
  maxBodyBytes: number;
  /** Same-origin redirects followed; 0 = none (the catalogue). */
  maxRedirects: number;
  /** Host of a draft base URL under test (allowed for this call only). */
  draftHost?: string | undefined;
  /** Failures to connect are `provider.local_unreachable` (local servers). */
  local?: boolean | undefined;
}

export interface FunnelRequest {
  url: string;
  method?: string | undefined;
  headers?: Readonly<Record<string, string>> | undefined;
  body?: Uint8Array | string | undefined;
  signal?: AbortSignal | undefined;
}

export interface FunnelResponse {
  response: Response;
  /** Time to response headers of the final hop, at least 1 ms (L04 §5.5). */
  latencyMs: number;
}

export interface Funnel {
  send(request: FunnelRequest, policy: CallPolicy): Promise<FunnelResponse>;
  /** A `fetch` for the AI SDK factories: every SDK request goes through `send` (§3 D item 6). */
  fetchFor(policy: CallPolicy): typeof globalThis.fetch;
}

export interface FunnelDeps {
  egress: Egress;
  transport: Transport;
  secrets: Pick<SecretStore, 'resolve'>;
  clock: Clock;
  desktopServer?: DesktopServer | undefined;
}

/**
 * On the Core of a host, a local server on a loopback address is one of the desktop (L24b §5.15).
 * This gives the way to it, or nothing while there is none.
 */
export type DesktopServer = (origin: string) => Promise<ServerWay | undefined>;

/** Headers a caller (or an SDK) may not set: credentials, cookies, framing, encoding. */
const STRIPPED = new Set([
  'authorization',
  'proxy-authorization',
  'x-api-key',
  'x-goog-api-key',
  'api-key',
  'cookie',
  'host',
  'content-length',
  'connection',
  'transfer-encoding',
  'accept-encoding',
  'keep-alive',
  'upgrade',
  'te',
]);

export function authHeaders(style: BrandAuthStyle, key: string): Record<string, string> {
  switch (style) {
    case 'bearer':
      return { authorization: `Bearer ${key}` };
    case 'x-api-key':
      return { 'x-api-key': key };
    case 'x-goog-api-key':
      return { 'x-goog-api-key': key };
    case 'none':
      return {};
  }
}

const REDIRECTS = new Set([301, 302, 303, 307, 308]);

function abortError(): Error {
  return new DOMException('The operation was aborted.', 'AbortError');
}

function networkError(error: unknown, policy: CallPolicy): KodaError {
  if (isKodaError(error)) return error;
  const code = (error as { code?: unknown } | null)?.code;
  const detail = typeof code === 'string' ? code : 'network error';
  if (code === 'ETIMEDOUT') return new KodaError('provider.timeout', { detail });
  return new KodaError(policy.local ? 'provider.local_unreachable' : 'provider.unreachable', {
    detail,
  });
}

function toBytes(body: FunnelRequest['body']): Uint8Array | undefined {
  if (body === undefined) return undefined;
  return typeof body === 'string' ? new TextEncoder().encode(body) : body;
}

// A reset after the complete request left the socket can conceal a billable result.
// A refusal before that point or an explicit HTTP rejection can be retried normally.
function trackDelivery(req: ClientRequest, delivery: MediaDelivery) {
  const sent = () => {
    delivery.possibleCharge = true;
  };
  req.once('finish', sent);
  req.once('response', (res) => {
    req.off('finish', sent);
    delivery.possibleCharge =
      res.statusCode !== undefined && res.statusCode >= 200 && res.statusCode < 300;
  });
}

export function createFunnel(deps: FunnelDeps): Funnel {
  const { egress, transport, secrets, clock, desktopServer } = deps;

  async function wayTo(url: URL, policy: CallPolicy): Promise<ServerWay | undefined> {
    if (!desktopServer || !policy.local) return undefined;
    if (!checkBaseUrl(url.origin, { hasKey: false }).loopback) return undefined;
    const way = await desktopServer(url.origin);
    // Whatever listens on that port of the host is not the server that the person chose.
    if (!way) throw new KodaError('provider.local_unreachable', { detail: 'no way to it' });
    return way;
  }

  async function exchange(
    url: URL,
    method: string,
    headers: Record<string, string>,
    body: Uint8Array | undefined,
    policy: CallPolicy,
    signal: AbortSignal | undefined,
    deadline: number | undefined,
  ) {
    // One cut for this hop: the first-byte timer and the caller's abort cover DNS, the proxy
    // tunnel and the wait for headers. Once cut, nothing is sent, however late a step answers.
    const cut = new AbortController();
    let req: ClientRequest | undefined;
    let timer: CancelTimer | undefined;
    let onAbort: (() => void) | undefined;
    try {
      return await new Promise<IncomingMessage>((resolve, reject) => {
        const fail = (error: Error) => {
          cut.abort();
          req?.destroy(error);
          reject(error);
        };
        if (signal?.aborted) return fail(abortError());
        onAbort = () => fail(abortError());
        signal?.addEventListener('abort', onAbort, { once: true });
        const left = deadline === undefined ? Infinity : Math.max(0, deadline - clock.now());
        timer = clock.setTimer(Math.min(policy.firstByteMs, left), () =>
          fail(new KodaError('provider.timeout', { detail: 'first byte' })),
        );
        const go = async (): Promise<IncomingMessage> => {
          const way = await wayTo(url, policy);
          const pinned = await egress.pin(url.hostname, policy.draftHost);
          if (cut.signal.aborted) throw abortError();
          const sent: Record<string, string> = { ...headers };
          if (policy.auth && url.origin === policy.auth.origin) {
            if (url.protocol === 'http:' && !cleartextKeyAllowed(pinned.address))
              throw new KodaError('provider.insecure_url', { detail: 'key over public http' });
            // Resolved per request and dropped with it (breakdown §4.1 rule 1); primes the
            // redactor.
            const key = secrets.resolve(policy.auth.ref, { targetOrigin: policy.auth.origin });
            Object.assign(sent, authHeaders(policy.auth.style, key));
          }
          const raw: RawRequest = { url, method, headers: sent, body, pinned, way };
          return transport.send(
            raw,
            (r) => {
              req = r;
              if (policy.delivery) trackDelivery(r, policy.delivery);
            },
            cut.signal,
          );
        };
        go().then(resolve, reject);
      });
    } catch (error) {
      if (error instanceof DOMException && error.name === 'AbortError') throw error;
      throw networkError(error, policy);
    } finally {
      timer?.();
      if (onAbort) signal?.removeEventListener('abort', onAbort);
    }
  }

  async function send(request: FunnelRequest, policy: CallPolicy): Promise<FunnelResponse> {
    const started = clock.now();
    const deadline = policy.totalMs === undefined ? undefined : started + policy.totalMs;
    let url: URL;
    try {
      url = new URL(request.url);
    } catch {
      throw new KodaError('provider.invalid_url', { detail: 'unparsable request url' });
    }
    let method = (request.method ?? 'GET').toUpperCase();
    let body = toBytes(request.body);
    const headers: Record<string, string> = {};
    for (const [name, value] of Object.entries(request.headers ?? {}))
      if (!STRIPPED.has(name.toLowerCase())) headers[name.toLowerCase()] = value;
    for (const [name, value] of Object.entries(policy.extraHeaders ?? {}))
      headers[name.toLowerCase()] = value;
    headers['accept-encoding'] = 'gzip, deflate, br';

    for (let hop = 0; ; hop += 1) {
      if (url.protocol !== 'http:' && url.protocol !== 'https:')
        throw new KodaError('provider.invalid_url', { detail: 'scheme' });
      if (url.username !== '' || url.password !== '')
        throw new KodaError('provider.invalid_url', { detail: 'userinfo' });
      const res = await exchange(url, method, headers, body, policy, request.signal, deadline);
      const status = res.statusCode ?? 0;
      const location = res.headers.location;
      if (REDIRECTS.has(status) && typeof location === 'string') {
        res.resume();
        let next: URL;
        try {
          next = new URL(location, url);
        } catch {
          throw new KodaError('provider.bad_response', { detail: 'bad redirect location' });
        }
        // L04 AC 24, §7: a redirect to another origin is never followed (with or without the key).
        if (next.origin !== url.origin)
          throw new KodaError('provider.bad_response', { detail: 'cross-origin redirect' });
        if (hop >= policy.maxRedirects)
          throw new KodaError('provider.bad_response', { detail: 'too many redirects' });
        if (status === 303 || ((status === 301 || status === 302) && method === 'POST')) {
          method = 'GET';
          body = undefined;
          delete headers['content-type'];
        }
        url = next;
        continue;
      }
      const latencyMs = Math.max(1, clock.now() - started);
      // An error body is read only to classify it and show a cut detail: 64 KiB is plenty.
      const failed = status >= 400;
      const response = toResponse(
        res,
        {
          maxBytes: failed ? Math.min(policy.maxBodyBytes, ERROR_BODY_MAX) : policy.maxBodyBytes,
          truncate: failed,
          idleMs: policy.idleMs,
          deadline,
          signal: request.signal,
        },
        clock,
        () => undefined,
      );
      return { response, latencyMs };
    }
  }

  function fetchFor(policy: CallPolicy): typeof globalThis.fetch {
    return async (input, init) => {
      const request = input instanceof Request ? input : undefined;
      const url = request ? request.url : input instanceof URL ? input.href : String(input);
      const headers: Record<string, string> = {};
      new Headers(init?.headers ?? request?.headers).forEach((value, name) => {
        headers[name] = value;
      });
      const rawBody = init?.body ?? request?.body ?? undefined;
      let body: Uint8Array | undefined;
      if (rawBody !== null && rawBody !== undefined) {
        // Encoding FormData twice generates two unrelated multipart boundaries.
        const encoded = new Response(rawBody);
        if (rawBody instanceof FormData) {
          const type = encoded.headers.get('content-type');
          if (type) headers['content-type'] = type;
        }
        body = new Uint8Array(await encoded.arrayBuffer());
      }
      const signal = init?.signal ?? request?.signal ?? undefined;
      const result = await send(
        { url, method: init?.method ?? request?.method, headers, body, signal },
        policy,
      );
      return result.response;
    };
  }

  return { send, fetchFor };
}
