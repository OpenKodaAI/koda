import http, { type ClientRequest, type IncomingMessage } from 'node:http';
import https from 'node:https';
import net, { type Socket } from 'node:net';
import tls from 'node:tls';
import { KodaError } from '../kernel';
import type { PinnedTarget } from './egress';
import { isIpLiteral } from '@koda/contracts/security/ip';

/**
 * One HTTP exchange on a socket opened to the **checked address literal** (DNS pinning, L03 §5.11).
 * The host name travels only as the `Host` header and the TLS SNI / certificate name. With
 * `HTTPS_PROXY` set, an `https` target is reached through a `CONNECT` tunnel to the checked IP
 * literal (L03 §5.11 "Proxy", R100), so the proxy cannot pick another address either.
 */

export interface ProxyConfig {
  /** `HTTPS_PROXY` / `https_proxy` (an `http://` proxy URL). */
  httpsProxy?: string | undefined;
  /** `NO_PROXY` / `no_proxy`: comma-separated host suffixes, `*` for all. */
  noProxy?: string | undefined;
}

/** Where a server listens that is not on this computer, as this computer reaches it. */
export type ServerWay = { socketPath: string } | { port: number };

export interface RawRequest {
  url: URL;
  method: string;
  headers: Record<string, string>;
  body: Uint8Array | undefined;
  pinned: PinnedTarget;
  /** Instead of the address and the port of the URL. */
  way?: ServerWay | undefined;
}

export interface Transport {
  /**
   * Sends the request; `onRequest` receives the live request so the caller can abort it. `signal`
   * covers the set-up before a request exists (the proxy tunnel and its TLS handshake): once it
   * is aborted nothing is written, however late the tunnel opens.
   */
  send(
    raw: RawRequest,
    onRequest: (req: ClientRequest) => void,
    signal?: AbortSignal,
  ): Promise<IncomingMessage>;
  close(): void;
}

const LOOPBACK = '127.0.0.1';

function literal(address: string): string {
  return address.includes(':') ? `[${address}]` : address;
}

export function bypassesProxy(host: string, noProxy: string | undefined): boolean {
  if (noProxy === undefined || noProxy.trim() === '') return false;
  return noProxy
    .split(',')
    .map((entry) => entry.trim().toLowerCase().replace(/:\d+$/, ''))
    .filter((entry) => entry !== '')
    .some((entry) => {
      if (entry === '*') return true;
      const suffix = entry.startsWith('*.') ? entry.slice(1) : entry;
      const bare = suffix.startsWith('.') ? suffix.slice(1) : suffix;
      return host === bare || host.endsWith(`.${bare}`);
    });
}

function proxyFor(
  raw: Pick<RawRequest, 'url' | 'pinned'>,
  config: ProxyConfig,
  tunnelHttp = false,
): URL | undefined {
  if (!config.httpsProxy) return undefined;
  if (raw.url.protocol !== 'https:' && !(tunnelHttp && raw.url.protocol === 'http:')) {
    return undefined;
  }
  if (raw.pinned.trust === 'discovery') return undefined;
  if (bypassesProxy(raw.pinned.host, config.noProxy)) return undefined;
  // A proxy we cannot speak to (not `http://`, or not a URL) fails the request: going direct
  // would bypass the network the user configured (L04 §7).
  let proxy: URL | undefined;
  try {
    proxy = new URL(config.httpsProxy);
  } catch {
    proxy = undefined;
  }
  if (proxy?.protocol !== 'http:')
    throw new KodaError('provider.unreachable', { detail: 'unsupported proxy' });
  return proxy;
}

function cancelled(): KodaError {
  return new KodaError('provider.unreachable', { detail: 'cancelled before sending' });
}

/** Opens a `CONNECT` tunnel to `address:port` through `proxy`; `signal` abandons it. */
export function connectTunnel(
  proxy: URL,
  address: string,
  port: number,
  signal?: AbortSignal,
): Promise<Socket> {
  const target = `${literal(address)}:${port}`;
  const headers: Record<string, string> = { host: target };
  if (proxy.username !== '') {
    const user = `${decodeURIComponent(proxy.username)}:${decodeURIComponent(proxy.password)}`;
    headers['proxy-authorization'] = `Basic ${Buffer.from(user).toString('base64')}`;
  }
  return new Promise((resolve, reject) => {
    const req = http.request({
      host: proxy.hostname,
      port: Number(proxy.port) || 80,
      method: 'CONNECT',
      path: target,
      headers,
      agent: false,
    });
    const onAbort = () => {
      req.destroy();
      reject(cancelled());
    };
    if (signal?.aborted) return onAbort();
    signal?.addEventListener('abort', onAbort, { once: true });
    req.once('close', () => signal?.removeEventListener('abort', onAbort));
    req.once('connect', (res: IncomingMessage, socket: Socket) => {
      // The tunnel outlives this request: a later error on it must not be unhandled.
      socket.on('error', () => socket.destroy());
      if (signal?.aborted) {
        socket.destroy();
        reject(cancelled());
      } else if (res.statusCode === 200) resolve(socket);
      else {
        socket.destroy();
        reject(
          new KodaError('provider.unreachable', { detail: `proxy refused ${res.statusCode}` }),
        );
      }
    });
    req.once('error', () =>
      reject(new KodaError('provider.unreachable', { detail: 'proxy unreachable' })),
    );
    req.end();
  });
}

/**
 * TLS over the tunnel, checked against the **vendor host name** (`host`; SNI only for names):
 * resolves once the handshake succeeded, so a certificate failure never reaches `http.request`.
 * Errors after that are kept on the socket (the request takes them over) and close the tunnel.
 */
function secureTunnel(
  tunnel: Socket,
  host: string,
  servername: string | undefined,
  ca: string | undefined,
): Promise<tls.TLSSocket> {
  return new Promise((resolve, reject) => {
    const secure = tls.connect({
      socket: tunnel,
      host,
      ...(servername ? { servername } : {}),
      ...(ca ? { ca } : {}),
    });
    secure.on('error', () => tunnel.destroy());
    secure.once('close', () => tunnel.destroy());
    secure.once('secureConnect', () => resolve(secure));
    secure.once('error', (error: Error & { code?: unknown }) => {
      secure.destroy();
      const code = typeof error.code === 'string' ? error.code : 'tls handshake failed';
      reject(new KodaError('provider.unreachable', { detail: code }));
    });
  });
}

function directTunnel(address: string, port: number, signal: AbortSignal): Promise<Socket> {
  return new Promise((resolve, reject) => {
    const socket = net.connect({ host: address, port });
    const stop = () => {
      socket.destroy();
      reject(cancelled());
    };
    signal.addEventListener('abort', stop, { once: true });
    socket.on('error', () => {
      signal.removeEventListener('abort', stop);
      reject(new KodaError('provider.unreachable', { detail: 'connection failed' }));
    });
    socket.once('connect', () => {
      signal.removeEventListener('abort', stop);
      resolve(socket);
    });
  });
}

/** TLS to a checked address, direct or through the user's proxy, for a protocol other than HTTP. */
export async function secureSocket(
  proxy: ProxyConfig,
  target: { host: string; address: string; port: number },
  ca: string | undefined,
  signal: AbortSignal,
): Promise<tls.TLSSocket> {
  if (signal.aborted) throw cancelled();
  const { host, address, port } = target;
  const url = new URL(`https://${literal(host)}`);
  const via = proxyFor({ url, pinned: { host, address, trust: 'compiled' } }, proxy);
  const tunnel = via
    ? await connectTunnel(via, address, port, signal)
    : await directTunnel(address, port, signal);
  const stop = () => tunnel.destroy();
  signal.addEventListener('abort', stop, { once: true });
  try {
    const secure = await secureTunnel(tunnel, host, isIpLiteral(host) ? undefined : host, ca);
    if (!signal.aborted) return secure;
    secure.destroy();
    throw cancelled();
  } finally {
    signal.removeEventListener('abort', stop);
  }
}

export interface TransportOptions {
  /** Extra trusted CA certificates; tests only (the loopback TLS fixture). */
  ca?: string | undefined;
  /**
   * `http:` targets go through the configured proxy too, by a `CONNECT` tunnel to the checked
   * address (`net.guardedFetch`, adv-m3 tools #20): a fetch the Core makes for an agent never
   * leaves past the network the user configured. The provider funnel keeps `http:` direct
   * (user-configured local and LAN servers).
   */
  tunnelHttp?: boolean | undefined;
}

export function createTransport(proxy: ProxyConfig, options: TransportOptions = {}): Transport {
  const httpAgent = new http.Agent({ keepAlive: true });
  const httpsAgent = new https.Agent({
    keepAlive: true,
    ...(options.ca ? { ca: options.ca } : {}),
  });

  async function send(
    raw: RawRequest,
    onRequest: (req: ClientRequest) => void,
    signal?: AbortSignal,
  ): Promise<IncomingMessage> {
    if (signal?.aborted) throw cancelled();
    const isHttps = raw.url.protocol === 'https:';
    const port = Number(raw.url.port) || (isHttps ? 443 : 80);
    const servername = isIpLiteral(raw.pinned.host) ? undefined : raw.pinned.host;
    const headers: Record<string, string> = { ...raw.headers, host: raw.url.host };
    if (raw.body !== undefined) headers['content-length'] = String(raw.body.byteLength);
    const base = {
      method: raw.method,
      path: `${raw.url.pathname}${raw.url.search}`,
      headers,
      host: raw.pinned.address,
      port,
      ...(raw.way && 'port' in raw.way ? { host: LOOPBACK, port: raw.way.port } : raw.way),
    };
    const via = raw.way ? undefined : proxyFor(raw, proxy, options.tunnelHttp === true);
    let req: ClientRequest;
    if (via && !isHttps) {
      const tunnel = await connectTunnel(via, raw.pinned.address, port, signal);
      if (signal?.aborted) {
        tunnel.destroy();
        throw cancelled();
      }
      req = http.request({ ...base, createConnection: () => tunnel });
    } else if (via) {
      const tunnel = await connectTunnel(via, raw.pinned.address, port, signal);
      const secure = await secureTunnel(tunnel, raw.pinned.host, servername, options.ca);
      // Timed out or aborted while the tunnel opened: the caller has moved on, send nothing.
      if (signal?.aborted) {
        secure.destroy();
        throw cancelled();
      }
      // No `agent`: Node uses `createConnection` only without one (`agent: false` would build a
      // fresh agent that ignores it and opens a second, cleartext connection).
      req = http.request({ ...base, createConnection: () => secure });
    } else if (isHttps) {
      req = https.request({ ...base, agent: httpsAgent, ...(servername ? { servername } : {}) });
    } else {
      req = http.request({ ...base, agent: httpAgent });
    }
    onRequest(req);
    return new Promise((resolve, reject) => {
      req.once('response', resolve);
      req.once('error', reject);
      if (raw.body !== undefined) req.end(raw.body);
      else req.end();
    });
  }

  return {
    send,
    close() {
      httpAgent.destroy();
      httpsAgent.destroy();
    },
  };
}
