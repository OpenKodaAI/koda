import {
  createServer,
  request as httpRequest,
  type IncomingMessage,
  type ServerResponse,
} from 'node:http';
import type { Duplex } from 'node:stream';
import { ownListener } from '../kernel';

/**
 * An HTTP server for callers of this machine or of a tunnel that ends on it (L18 §5.5). It binds
 * 127.0.0.1 only and answers one request per connection. What a request means is its caller's:
 * this file bounds what a stranger can make the Core hold, and logs nothing of what was sent.
 */

export interface LoopbackRequest {
  method: string;
  /** The request target as sent, query included. */
  path: string;
  /** Names in lower case; repeated headers are joined as Node joins them. */
  headers: Readonly<Record<string, string | undefined>>;
  /** The raw body, or null over `limit`. A second call gives the first result. */
  read(limit: number): Promise<Uint8Array | null>;
}

export interface LoopbackResponse {
  status: number;
  headers?: Readonly<Record<string, string>>;
  body?: string;
}

export interface LoopbackServer {
  port: number;
  /** Posts to this server's own address, and nowhere else. Gives the status of the answer. */
  post(path: string, headers: Readonly<Record<string, string>>, body: string): Promise<number>;
  /** Ends open connections and resolves when the port is free. */
  close(): Promise<void>;
}

export type ListenLoopback = (
  port: number,
  handle: (request: LoopbackRequest) => Promise<LoopbackResponse>,
  limits: { headerBytes: number; requestMs: number; connections: number },
) => Promise<LoopbackServer | null>;

function reader(req: IncomingMessage) {
  let result: Promise<Uint8Array | null> | undefined;
  return (limit: number) =>
    (result ??= new Promise((resolve, reject) => {
      const chunks: Buffer[] = [];
      let size = 0;
      const settle = (done: () => void) => {
        req.off('data', data);
        req.off('end', end);
        req.off('close', cut);
        done();
      };
      const data = (chunk: Buffer) => {
        size += chunk.length;
        chunks.push(chunk);
        if (size <= limit) return;
        req.pause();
        settle(() => resolve(null));
      };
      const end = () => settle(() => resolve(Buffer.concat(chunks)));
      const cut = () => settle(() => reject(new Error('the sender left')));
      req.on('data', data).once('end', end).once('close', cut);
      req.on('error', () => undefined);
    }));
}

/** A second `host` or `content-length` is how two servers are made to read one request differently. */
function ambiguous(req: IncomingMessage): boolean {
  const names = req.rawHeaders.filter((_, i) => i % 2 === 0).map((name) => name.toLowerCase());
  return ['host', 'content-length'].some(
    (name) => names.filter((other) => other === name).length > 1,
  );
}

function answer(res: ServerResponse, { status, headers, body }: LoopbackResponse): void {
  if (res.destroyed || res.headersSent) return;
  const text = body ?? '';
  res.writeHead(status, {
    ...(text ? { 'content-type': 'application/json' } : {}),
    'content-length': Buffer.byteLength(text),
    'cache-control': 'no-store',
    connection: 'close',
    ...headers,
  });
  res.end(text);
}

/**
 * A client that speaks HTTP/2 offers `h2c` with its first request and takes an answer in HTTP/1.1.
 * Without a listener for upgrades Node gives such a request to the handler like any other.
 */
const plain = ({ headers: { upgrade } }: IncomingMessage) =>
  upgrade === undefined || upgrade.trim().toLowerCase() === 'h2c';

const refuse = (socket: Duplex, status: string) => {
  socket.on('error', () => undefined);
  socket.end(`HTTP/1.1 ${status}\r\nConnection: close\r\nContent-Length: 0\r\n\r\n`);
};

export const listenLoopback: ListenLoopback = async (port, handle, limits) => {
  const receive = async (req: IncomingMessage, res: ServerResponse) => {
    if (ambiguous(req)) return answer(res, { status: 400 });
    if (!plain(req)) return answer(res, { status: 404 });
    const headers: Record<string, string | undefined> = {};
    for (const [name, value] of Object.entries(req.headers))
      headers[name] = Array.isArray(value) ? value.join(', ') : value;
    const request = { method: req.method ?? '', path: req.url ?? '', headers, read: reader(req) };
    answer(res, await handle(request));
  };
  const server = createServer(
    {
      maxHeaderSize: limits.headerBytes,
      headersTimeout: limits.requestMs,
      requestTimeout: limits.requestMs,
      connectionsCheckingInterval: Math.min(1000, limits.requestMs),
      keepAlive: false,
    },
    (req, res) => {
      res.sendDate = false;
      receive(req, res).catch(() => answer(res, { status: 500 }));
    },
  );
  server.maxConnections = limits.connections;
  ownListener(server);
  server.on('checkContinue', (_req, res: ServerResponse) => answer(res, { status: 417 }));
  server.on('connect', (_req, socket) => refuse(socket, '404 Not Found'));
  server.on('clientError', (error: NodeJS.ErrnoException, socket) => {
    if (!socket.writable) return;
    const code = error.code;
    if (code === 'HPE_HEADER_OVERFLOW') refuse(socket, '431 Request Header Fields Too Large');
    else if (code === 'ERR_HTTP_REQUEST_TIMEOUT') refuse(socket, '408 Request Timeout');
    else refuse(socket, '400 Bad Request');
  });

  const bound = await new Promise<number | null>((resolve, reject) => {
    server.once('error', (error: NodeJS.ErrnoException) => {
      // `EACCES`: Windows keeps ranges of ports for itself.
      if (error.code === 'EADDRINUSE' || error.code === 'EACCES') resolve(null);
      else reject(error);
    });
    server.listen({ host: '127.0.0.1', port, exclusive: true }, () => {
      const address = server.address();
      resolve(typeof address === 'object' && address ? address.port : null);
    });
  });
  if (bound === null) return null;
  server.on('error', () => undefined);
  let closing: Promise<void> | undefined;

  return {
    port: bound,
    post: (path, headers, body) =>
      new Promise((resolve, reject) => {
        const req = httpRequest(
          {
            host: '127.0.0.1',
            port: bound,
            path,
            method: 'POST',
            headers: { ...headers, 'content-length': Buffer.byteLength(body) },
            timeout: limits.requestMs,
            agent: false,
          },
          (res) => {
            res.resume();
            resolve(res.statusCode ?? 0);
          },
        );
        req.once('timeout', () => req.destroy(new Error('no answer')));
        req.once('error', reject);
        req.end(body);
      }),
    close: () =>
      (closing ??= new Promise((resolve) => {
        server.close(() => {
          resolve();
        });
        server.closeAllConnections();
      })),
  };
};
