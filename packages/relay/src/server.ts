import { STATUS_CODES, createServer as createHttp, type Server } from 'node:http';
import { createServer as createHttps } from 'node:https';
import type { AddressInfo, Socket } from 'node:net';
import type { Duplex } from 'node:stream';
import { WebSocketServer } from 'ws';
import type { Clock } from './clock';
import { answerHeaders } from './headers';
import { createCrowd } from './limits';
import type { Log } from './log';
import { CONTROL_BYTES, RELAY_CLOSE, RELAY_LIMITS } from './protocol';
import { createRooms } from './rooms';
import { routeOf } from './routes';
import type { Shell } from './shell';
import { sourceOf } from './source';
import { takeWebhook } from './webhook-request';
import { wsPipe } from './ws-pipe';

/** The network of the relay (L24 §5.8). Everything that decides is in the other files. */

/** Time for a connection to say what it wants, and then for its answer. */
const REQUEST_MS = 5_000;
const ANSWER_MS = 30_000;
const CONNECTIONS = 512;

export interface Certificate {
  key: string | Buffer;
  cert: string | Buffer;
}
export interface RelayOptions {
  host: string;
  port: number;
  /** Absent only behind a proxy, and then the address is a loopback one (`options.ts`). */
  certificate?: Certificate | undefined;
  rooms: readonly string[];
  shell: Shell;
  clock: Clock;
  log: Log;
}
export interface Relay {
  readonly port: number;
  renew(certificate: Certificate): void;
  close(): Promise<void>;
}

const LIMITS = {
  maxHeaderSize: 32_768,
  // Every connection has its own deadline here.
  headersTimeout: 0,
  requestTimeout: 0,
  keepAliveTimeout: 0,
  connectionsCheckingInterval: 2 ** 31 - 1,
};
const secured = (certificate: Certificate) => ({
  ...certificate,
  minVersion: 'TLSv1.2' as const,
});
const peerId = (socket: Socket) => `${socket.remoteAddress ?? ''} ${String(socket.remotePort)}`;

export async function startRelay(options: RelayOptions): Promise<Relay> {
  const { clock, log, shell, certificate } = options;
  const rooms = createRooms({ clock, log, allowed: options.rooms });
  const crowd = createCrowd(CONNECTIONS);
  const shared = { noServer: true, clientTracking: false, perMessageDeflate: false };
  const forCores = new WebSocketServer({ ...shared, maxPayload: CONTROL_BYTES });
  const forDevices = new WebSocketServer({ ...shared, maxPayload: RELAY_LIMITS.payloadBytes });
  const server: Server = certificate
    ? createHttps({ ...LIMITS, ...secured(certificate), handshakeTimeout: REQUEST_MS })
    : createHttp(LIMITS);

  /** Raw connections. Over TLS a request has another socket object, with the same peer. */
  const guests = new Map<string, { wait(ms: number): void; known(): void }>();
  const sockets = new Set<Socket>();
  server.on('connection', (socket: Socket) => {
    const id = peerId(socket);
    const cut = () => void socket.destroy();
    let cancel = clock.setTimer(REQUEST_MS, cut);
    // Behind a proxy all of them are the proxy, and the oldest one goes.
    const leave = crowd.enter(sourceOf(socket.remoteAddress, undefined, false), cut);
    sockets.add(socket);
    guests.set(id, {
      wait(ms) {
        cancel();
        if (ms > 0) cancel = clock.setTimer(ms, cut);
      },
      known: leave,
    });
    socket.on('error', () => undefined);
    socket.once('close', () => {
      cancel();
      leave();
      sockets.delete(socket);
      guests.delete(id);
    });
  });

  function refuse(socket: Duplex, status: number, retryAfter?: number): void {
    const headers = {
      ...answerHeaders(),
      'Content-Length': '0',
      ...(retryAfter === undefined ? {} : { 'Retry-After': String(retryAfter) }),
    };
    const lines = Object.entries(headers).map(([name, value]) => `${name}: ${value}`);
    const head = `HTTP/1.1 ${status.toString()} ${STATUS_CODES[status] ?? ''}`;
    socket.on('error', () => undefined);
    if (socket.writable) socket.end(`${[head, ...lines].join('\r\n')}\r\n\r\n`);
    else socket.destroy();
  }
  server.on('tlsClientError', (_error, socket) => socket.destroy());
  server.on('clientError', (error: NodeJS.ErrnoException, socket) => {
    log.count('request.failed');
    refuse(socket, error.code === 'HPE_HEADER_OVERFLOW' ? 431 : 400);
  });
  for (const wss of [forCores, forDevices])
    wss.on('wsClientError', (_error, socket) => refuse(socket, 400));

  server.on('request', (request, response) => {
    guests.get(peerId(request.socket))?.wait(ANSWER_MS);
    const route = routeOf(request, false, rooms.has);
    if ('webhook' in route) return takeWebhook({ rooms, log }, route.webhook, request, response);
    if (request.url?.startsWith('/w/') && 'refuse' in route) log.webhook(route.refuse);
    const file = 'file' in route ? shell.file(route.file) : undefined;
    response.writeHead(file ? 200 : 'refuse' in route ? route.refuse : 404, {
      ...answerHeaders(file && 'file' in route ? route.file : undefined),
      'Content-Length': file?.bytes.byteLength ?? 0,
      ...(file ? { 'Content-Type': file.type } : {}),
      ...('refuse' in route && route.allow ? { Allow: route.allow } : {}),
    });
    response.end(request.method === 'HEAD' ? undefined : file?.bytes);
  });

  server.on('upgrade', (request, socket, head) => {
    const guest = guests.get(peerId(request.socket));
    const route = routeOf(request, true, rooms.has);
    const device = 'device' in route ? route.device : undefined;
    if (!guest || (device === undefined && !('core' in route))) {
      guest?.wait(ANSWER_MS);
      return refuse(socket, 'refuse' in route ? route.refuse : 400);
    }
    if (device !== undefined && !rooms.isAttached(device)) return refuse(socket, 503, 60);
    const said = request.headers['x-forwarded-for'];
    const forwarded = Array.isArray(said) ? said.join(',') : said;
    const source = sourceOf(request.socket.remoteAddress, forwarded, certificate === undefined);
    (device === undefined ? forCores : forDevices).handleUpgrade(request, socket, head, (ws) => {
      guest.wait(0);
      guest.known();
      const { pipe, listen } = wsPipe(ws, clock);
      const events =
        device === undefined ? rooms.core(pipe, source) : rooms.device(device, pipe, source);
      if (events) listen(events);
      else pipe.close(RELAY_CLOSE.again);
    });
  });

  await new Promise<void>((resolve, reject) => {
    server.once('error', reject);
    server.listen({ host: options.host, port: options.port }, () => {
      server.off('error', reject);
      // An error after this point is of one connection and must not end the relay.
      server.on('error', () => log.count('request.failed'));
      resolve();
    });
  });
  return {
    port: (server.address() as AddressInfo).port,
    renew(next) {
      if ('setSecureContext' in server && typeof server.setSecureContext === 'function')
        server.setSecureContext(secured(next));
    },
    async close() {
      const ended = new Promise<void>((resolve) => void server.close(() => resolve()));
      rooms.stop();
      await new Promise<void>((resolve) => void clock.setTimer(100, resolve));
      for (const socket of sockets) socket.destroy();
      await ended;
    },
  };
}
