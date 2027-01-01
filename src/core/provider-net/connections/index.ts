import type { ClientRequest } from 'node:http';
import { TLSSocket } from 'node:tls';
import { KodaError, isKodaError, type Clock } from '../../kernel';
import { toResponse } from '../body';
import { markUnsent, type ConnectionPolicy, type OAuthTransport } from '../connection-transport';
import { systemResolver, type HostResolver } from '../egress';
import { blocked } from '../guarded/address';
import { guardedHop, asNetError } from '../guarded/guarded-fetch';
import { createTransport, type ProxyConfig, type Transport } from '../transport';
import { headersFor, limits, pin } from './policy';

export interface ConnectionTransportDeps {
  clock: Clock;
  resolver?: HostResolver | undefined;
  proxy?: ProxyConfig | undefined;
  testCa?: string | undefined;
}
function netError(error: unknown) {
  const mapped = asNetError(error);
  if (isKodaError(mapped) && mapped.code.startsWith('net.')) return mapped;
  if (mapped instanceof DOMException && mapped.name === 'AbortError') return mapped;
  return new KodaError('net.unreachable');
}
/** Calls `onReady` once the request has a socket it can write to: after TCP and TLS are up. */
function whenWritable(req: ClientRequest, onReady: () => void) {
  req.once('socket', (socket) => {
    if (!socket.connecting) onReady();
    else socket.once(socket instanceof TLSSocket ? 'secureConnect' : 'connect', onReady);
  });
}
async function readBody(request: Request, maxBytes: number) {
  if (!request.body) return undefined;
  const reader = request.body.getReader();
  const chunks: Uint8Array[] = [];
  let bytes = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) return Buffer.concat(chunks);
      bytes += value.byteLength;
      if (bytes > maxBytes) throw new KodaError('net.too_large');
      chunks.push(value);
    }
  } finally {
    void reader.cancel().catch(() => undefined);
  }
}

function mayInspectRedirect(
  request: Request,
  policy: ConnectionPolicy,
  status: number,
  locations: readonly string[] | undefined,
) {
  if (policy.kind === 'runtime' || status === 304) return true;
  if (policy.kind !== 'integration' || !policy.manualForgeRedirect) return false;
  if (request.method !== 'GET' || request.redirect !== 'manual') return false;
  return (
    [301, 302, 303, 307, 308].includes(status) &&
    locations?.length === 1 &&
    Boolean(locations[0]?.trim())
  );
}

function streaming(request: Request, policy: ConnectionPolicy) {
  switch (policy.kind) {
    case 'registry':
      return false;
    case 'mcp-oauth':
      return (
        request.method === 'GET' && request.headers.get('accept')?.includes('text/event-stream')
      );
    default:
      return true;
  }
}
export function createConnectionTransport(
  deps: ConnectionTransportDeps,
): OAuthTransport & { close(): void } {
  const { clock, resolver = systemResolver } = deps;
  const transport = createTransport(deps.proxy ?? {}, {
    tunnelHttp: true,
    ca: __KODA_TEST_HOOKS__ ? deps.testCa : undefined,
  });
  const closed = new AbortController();
  async function prepare(
    url: URL,
    policy: ConnectionPolicy,
    ms: number,
    signal: AbortSignal,
    request?: Request,
    maxBytes = 0,
  ) {
    signal.throwIfAborted();
    let abort: () => void = () => {};
    let cancel = () => {};
    try {
      const stop = new Promise<never>((_, reject) => {
        abort = () => reject(new DOMException('Aborted', 'AbortError'));
        signal.addEventListener('abort', abort, { once: true });
        cancel = clock.setTimer(ms, () => reject(new KodaError('net.timeout')));
      });
      return await Promise.race([
        stop,
        Promise.all([
          pin(url, policy, resolver),
          request ? readBody(request, maxBytes) : undefined,
        ]),
      ]);
    } finally {
      signal.removeEventListener('abort', abort);
      cancel();
    }
  }
  return {
    async checkOAuth(raw, policy, signal) {
      const url = URL.parse(raw);
      if (!url || !['http:', 'https:'].includes(url.protocol)) throw blocked('scheme');
      await prepare(
        url,
        policy,
        limits(url, 'GET', policy).connectMs,
        signal ? AbortSignal.any([closed.signal, signal]) : closed.signal,
      );
    },
    async send(request, policy) {
      const signal = AbortSignal.any([closed.signal, request.signal]);
      const url = new URL(request.url);
      const options = limits(url, request.method, policy);
      const start = clock.now();
      const deadline = start + options.totalMs;
      const headers = headersFor(request, policy);
      let sent = false;
      const observed: Transport = {
        ...transport,
        send: (raw, onRequest, cut) =>
          transport.send(
            raw,
            (req) => {
              whenWritable(req, () => {
                sent = true;
              });
              onRequest(req);
            },
            cut,
          ),
      };
      try {
        const [target, body] = await prepare(
          url,
          policy,
          options.connectMs,
          signal,
          request,
          options.maxBytes,
        );
        const connectMs = Math.max(0, start + options.connectMs - clock.now());
        const res = await guardedHop(
          { clock, transport: observed },
          url,
          target,
          headers,
          { connectMs },
          deadline,
          signal,
          request.method,
          body,
        );
        const status = res.statusCode ?? 0;
        if (
          status >= 300 &&
          status < 400 &&
          !mayInspectRedirect(request, policy, status, res.headersDistinct.location)
        ) {
          res.destroy();
          throw blocked('redirect');
        }
        const response = toResponse(
          res,
          { signal, deadline, maxBytes: options.maxBytes, idleMs: options.totalMs },
          clock,
          () => {},
        );
        response.headers.delete('set-cookie');
        if (!response.body || streaming(request, policy)) return response;
        return new Response(await response.arrayBuffer(), { headers: response.headers, status });
      } catch (error) {
        const failure = netError(error);
        throw sent ? failure : markUnsent(failure);
      }
    },
    close() {
      closed.abort();
      transport.close();
    },
  };
}
export { listenOAuth } from './callback';
export { createSocketTransport } from './socket';
export type { GuardedSocket, SocketRequest, SocketTransport } from './socket';
