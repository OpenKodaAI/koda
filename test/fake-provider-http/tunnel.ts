import {
  createServer as createHttpServer,
  type IncomingMessage,
  type RequestListener,
} from 'node:http';
import { createServer as createHttpsServer } from 'node:https';
import net, { type AddressInfo, type Socket } from 'node:net';
import type { RecordedRequest } from './server';

/**
 * Loopback fixtures for the corporate-proxy path (L03 §5.11 "Proxy", R100): a TLS upstream that
 * stands in for a vendor host, and a `CONNECT` proxy. Both record what crosses them so a test can
 * prove the request reached the vendor only inside the tunnel, encrypted, with the certificate
 * checked against the vendor's host name.
 */

/**
 * A self-signed certificate for `api.vendor.test` only (no IP SAN), valid until 2126. It is a test
 * fixture with no value outside these tests; the key is not a secret of anything.
 */
export const TEST_TLS = {
  host: 'api.vendor.test',
  key: `-----BEGIN PRIVATE KEY-----
MIGHAgEAMBMGByqGSM49AgEGCCqGSM49AwEHBG0wawIBAQQgt9wPR1AkBeyTekYg
SK76f7FA95VB5cLwl3ehARmpHZShRANCAASI7NOlx1oOUU6L/ceWnK1Mac6CaARL
zi39Srl+KSOjBHD+8jzUinZgJdQqZjxcwoTRfAufnkU4XW22xOmLNbgu
-----END PRIVATE KEY-----
`,
  cert: `-----BEGIN CERTIFICATE-----
MIIBpzCCAU2gAwIBAgIUXFYVYk4bl6T988OfpF5FbvtZzVYwCgYIKoZIzj0EAwIw
GjEYMBYGA1UEAwwPYXBpLnZlbmRvci50ZXN0MCAXDTI2MTIxMTIxMTY1NVoYDzIx
MjYxMTE3MjExNjU1WjAaMRgwFgYDVQQDDA9hcGkudmVuZG9yLnRlc3QwWTATBgcq
hkjOPQIBBggqhkjOPQMBBwNCAASI7NOlx1oOUU6L/ceWnK1Mac6CaARLzi39Srl+
KSOjBHD+8jzUinZgJdQqZjxcwoTRfAufnkU4XW22xOmLNbguo28wbTAdBgNVHQ4E
FgQU5GHBGzGt9E+P3DR3ihPrMhweTpswHwYDVR0jBBgwFoAU5GHBGzGt9E+P3DR3
ihPrMhweTpswDwYDVR0TAQH/BAUwAwEB/zAaBgNVHREEEzARgg9hcGkudmVuZG9y
LnRlc3QwCgYIKoZIzj0EAwIDSAAwRQIgILANZYIavOlLyXweIXV3xl98anJVvDG4
jjBMwL6bpGMCIQCGsmTXZhAcuaP73kqCmAT4sGPgpp8jqLwyj/yuTnXlSw==
-----END CERTIFICATE-----
`,
} as const;

export interface TlsUpstream {
  port: number;
  /** Requests decrypted by the TLS server. */
  requests: RecordedRequest[];
  /** First bytes of every connection that did not open with a TLS handshake (cleartext). */
  cleartext: Buffer[];
  /** Remote ports of every connection the upstream accepted. */
  peers: number[];
  close(): Promise<void>;
}

function readBody(req: IncomingMessage): Promise<string> {
  return new Promise((resolve) => {
    const chunks: Buffer[] = [];
    req.on('data', (c: Buffer) => chunks.push(c));
    req.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')));
  });
}

/**
 * A vendor stand-in: one port that sniffs each connection's first byte. A TLS handshake (0x16) is
 * handed to an HTTPS server answering `{ "data": [] }`; anything else is recorded as cleartext and
 * closed.
 */
export async function startTlsUpstream(
  serve?: RequestListener,
  listenPort = 0,
): Promise<TlsUpstream> {
  const requests: RecordedRequest[] = [];
  const cleartext: Buffer[] = [];
  const peers: number[] = [];
  const sockets = new Set<Socket>();
  const https = createHttpsServer({ key: TEST_TLS.key, cert: TEST_TLS.cert }, (req, res) => {
    void readBody(req).then((body) => {
      requests.push({
        method: req.method ?? 'GET',
        path: req.url ?? '/',
        headers: { ...req.headers },
        body,
      });
      if (serve) return serve(req, res);
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end('{"data":[]}');
    });
  });
  https.on('tlsClientError', () => undefined);
  const raw = net.createServer((socket) => {
    sockets.add(socket);
    socket.once('close', () => sockets.delete(socket));
    socket.on('error', () => undefined);
    peers.push(socket.remotePort ?? 0);
    socket.once('data', (first: Buffer) => {
      if (first[0] === 0x16) {
        socket.pause();
        socket.unshift(first);
        https.emit('connection', socket);
        return;
      }
      cleartext.push(first);
      socket.on('data', (more: Buffer) => cleartext.push(more));
      setTimeout(() => socket.destroy(), 50);
    });
  });
  await new Promise<void>((resolve, reject) => {
    raw.once('error', reject);
    raw.listen(listenPort, '127.0.0.1', () => {
      raw.off('error', reject);
      resolve();
    });
  });
  const { port } = raw.address() as AddressInfo;
  return {
    port,
    requests,
    cleartext,
    peers,
    close() {
      for (const s of sockets) s.destroy();
      https.closeAllConnections();
      return new Promise((resolve) => raw.close(() => resolve()));
    },
  };
}

/** Real time for stray sockets to show up (a second connection would arrive within it). */
export function settleSockets(ms = 100): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/**
 * `tunnel` relays; `reset` answers 200 then drops the tunnel; `refuse` answers 403; `hold` answers
 * nothing until `release()` (a slow proxy).
 */
export type ProxyMode = 'tunnel' | 'reset' | 'refuse' | 'hold';

export interface ConnectProxy {
  url: string;
  /** Targets of every `CONNECT` (`host:port`). */
  connects: string[];
  /** Every byte the client sent through any tunnel. */
  fromClient: Buffer[];
  /** Local ports of the proxy's own upstream connections. */
  upstreamPorts: number[];
  mode: ProxyMode;
  /** `hold` mode: answers the held `CONNECT`s now (as `tunnel`). */
  release(): void;
  close(): Promise<void>;
}

export async function startConnectProxy(
  mode: ProxyMode = 'tunnel',
  loopbackPort?: number,
): Promise<ConnectProxy> {
  const connects: string[] = [];
  const fromClient: Buffer[] = [];
  const upstreamPorts: number[] = [];
  const sockets = new Set<Socket>();
  const track = (s: Socket) => {
    sockets.add(s);
    s.once('close', () => sockets.delete(s));
    s.on('error', () => undefined);
  };
  const state = { mode };
  const held: (() => void)[] = [];
  const server = createHttpServer();
  server.on('connect', (req: IncomingMessage, client: Socket, head: Buffer) => {
    track(client);
    connects.push(req.url ?? '');
    if (state.mode === 'refuse') {
      client.end('HTTP/1.1 403 Forbidden\r\n\r\n');
      return;
    }
    if (state.mode === 'reset') {
      client.write('HTTP/1.1 200 Connection Established\r\n\r\n', () => client.destroy());
      return;
    }
    if (state.mode === 'hold') {
      held.push(() => relay(req, client, head));
      return;
    }
    relay(req, client, head);
  });
  function relay(req: IncomingMessage, client: Socket, head: Buffer): void {
    const [host = '', port = '0'] = (req.url ?? '').split(/:(?=\d+$)/);
    // A pinned public address can stand for a fixture without connecting outside loopback.
    const address = loopbackPort === undefined ? host.replace(/^\[|\]$/g, '') : '127.0.0.1';
    const upstream = net.connect(loopbackPort ?? Number(port), address, () => {
      upstreamPorts.push(upstream.localPort ?? 0);
      client.write('HTTP/1.1 200 Connection Established\r\n\r\n');
      if (head.length > 0) {
        fromClient.push(head);
        upstream.write(head);
      }
      client.on('data', (chunk: Buffer) => fromClient.push(chunk));
      client.pipe(upstream);
      upstream.pipe(client);
    });
    track(upstream);
    upstream.once('error', () => client.destroy());
  }
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address() as AddressInfo;
  return {
    url: `http://127.0.0.1:${port}`,
    connects,
    fromClient,
    upstreamPorts,
    get mode() {
      return state.mode;
    },
    set mode(next: ProxyMode) {
      state.mode = next;
    },
    release() {
      for (const go of held.splice(0)) go();
    },
    close() {
      for (const s of sockets) s.destroy();
      return new Promise((resolve) => server.close(() => resolve()));
    },
  };
}
