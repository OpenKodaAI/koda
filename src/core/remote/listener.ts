import { createServer as createHttp, type IncomingMessage, type Server } from 'node:http';
import { createServer as createHttps } from 'node:https';
import type { Socket } from 'node:net';
import type { Duplex } from 'node:stream';
import { STATUS_CODES } from 'node:http';
import { WebSocketServer } from 'ws';
import { KodaError, ownListener, type Clock } from '../kernel';
import { assertBind, type Bind } from './addresses';
import { CLOSE } from './close-codes';
import type { Room, Rooms } from './crowd';
import { STRANGER_MS } from './greeting';
import { judge, type GateRules } from './gate';
import { answerHeaders } from './headers';
import type { RemoteLink, RemoteShell } from './ports';
import { isLoopback, sourceOf } from './source';
import { ALIVE_MS, wsLink } from './ws-link';

/** The sockets of remote access (L24 §5.1). `node:http` and `ws` are used here and nowhere else. */

const ANSWER_MS = 30_000;

export interface Certificate {
  key: string;
  cert: string;
}
export interface ListenerOptions {
  binds: readonly Bind[];
  port: number;
  certificate?: Certificate | undefined;
  rules: GateRules;
  rooms: Rooms;
  shell: RemoteShell;
  clock: Clock;
  accept(link: RemoteLink): void;
  aliveMs?: number;
  /** Tests replace the address, never the rule: nothing in a test may be reached from outside. */
  bindTo?(address: string): string;
}
export interface Listener {
  renew(certificate: Certificate): void;
  /** Stops listening and cuts whoever is left. */
  close(): Promise<void>;
}

/** A connection of which nobody knows yet whose it is. */
interface Guest {
  openedAt: number;
  wait(ms: number): void;
  /** Goes on to the next room. False when that has no place, and then the connection is cut. */
  enter(room: Room, source: string | null): boolean;
  known(): void;
}

const NOT_HERE = new Set(['EADDRNOTAVAIL', 'EAFNOSUPPORT', 'EINVAL']);
const peerId = (socket: Socket) => `${socket.remoteAddress ?? ''} ${String(socket.remotePort)}`;

function makeServer(bind: Bind, certificate: Certificate | undefined): Server {
  const options = {
    maxHeaderSize: 8_192,
    requireHostHeader: false,
    // Koda has its own deadline for each connection, so Node needs no interval for the server.
    headersTimeout: 0,
    requestTimeout: 0,
    keepAliveTimeout: 0,
    connectionsCheckingInterval: 2 ** 31 - 1,
  };
  if (!bind.tls) return createHttp(options);
  if (!certificate) throw new KodaError('remote.tls_required');
  return createHttps({
    ...options,
    ...certificate,
    minVersion: 'TLSv1.2',
    handshakeTimeout: 5_000,
  });
}

function openOne(server: Server, bind: Bind, options: ListenerOptions): Promise<boolean> {
  assertBind(bind);
  const address = options.bindTo?.(bind.address) ?? bind.address;
  return new Promise((resolve, reject) => {
    const failed = (error: NodeJS.ErrnoException) => {
      if (bind.optional && NOT_HERE.has(error.code ?? '')) resolve(false);
      else if (error.code === 'EADDRINUSE' || error.code === 'EACCES')
        reject(new KodaError('remote.port_in_use', { params: { port: options.port } }));
      else reject(new KodaError('core.internal', { detail: `listen ${error.code ?? 'failed'}` }));
    };
    server.once('error', failed);
    ownListener(server).listen(
      { host: address, port: options.port, ipv6Only: address.includes(':') },
      () => {
        server.off('error', failed);
        // An error after this point is of one connection and must not end the Core.
        server.on('error', () => undefined);
        resolve(true);
      },
    );
  });
}

export async function openListener(options: ListenerOptions): Promise<Listener> {
  const { clock, rules, rooms } = options;
  const { secure } = rules.address;
  const sockets = new Set<Socket>();
  const links = new Map<RemoteLink, Promise<void>>();
  const wss = new WebSocketServer({
    noServer: true,
    clientTracking: false,
    perMessageDeflate: false,
    maxPayload: 65_535,
  });
  const servers: Server[] = [];

  function refuse(socket: Duplex, status: number): void {
    const headers = { ...answerHeaders({ secure }), 'Content-Length': '0' };
    const lines = Object.entries(headers).map(([name, value]) => `${name}: ${value}`);
    const head = `HTTP/1.1 ${status.toString()} ${STATUS_CODES[status] ?? ''}`;
    socket.on('error', () => undefined);
    if (socket.writable) socket.end(`${[head, ...lines].join('\r\n')}\r\n\r\n`);
    else socket.destroy();
  }
  wss.on('wsClientError', (_error, socket) => refuse(socket, 400));

  function serve(server: Server): void {
    /** Raw connections. Over TLS a request has another socket object, with the same peer. */
    const guests = new Map<string, Guest>();
    const guestOf = (request: IncomingMessage) => guests.get(peerId(request.socket));

    server.on('connection', (socket: Socket) => {
      const id = peerId(socket);
      const cut = () => void socket.destroy();
      let cancel = clock.setTimer(STRANGER_MS, cut);
      let leave: (() => void) | undefined;
      const enter = (room: Room, source: string | null) => {
        leave?.();
        leave = room.enter(source, cut);
        if (!leave) cut();
        return leave !== undefined;
      };
      enter(rooms.silent, sourceOf(socket.remoteAddress, { configured: false, value: undefined }));
      sockets.add(socket);
      guests.set(id, {
        openedAt: clock.now(),
        wait(ms) {
          cancel();
          if (ms > 0) cancel = clock.setTimer(ms, cut);
        },
        enter,
        known: () => leave?.(),
      });
      socket.on('error', () => undefined);
      socket.once('close', () => {
        cancel();
        leave?.();
        sockets.delete(socket);
        guests.delete(id);
      });
      if (!rules.outside && !isLoopback(socket.remoteAddress)) cut();
    });
    server.on('tlsClientError', (_error, socket) => socket.destroy());
    server.on('clientError', (error: NodeJS.ErrnoException, socket) => {
      refuse(socket, error.code === 'HPE_HEADER_OVERFLOW' ? 431 : 400);
    });
    server.on('request', (request, response) => {
      // A body is never read. The connection ends with the answer.
      guestOf(request)?.wait(ANSWER_MS);
      const verdict = judge(request, false, rules);
      const file = 'file' in verdict ? options.shell.file(verdict.file) : undefined;
      const status = file ? 200 : 'refuse' in verdict ? verdict.refuse : 404;
      const headers = answerHeaders({
        secure,
        ...(file && 'file' in verdict ? { path: verdict.file } : {}),
      });
      response.writeHead(status, {
        ...headers,
        'Content-Length': file?.bytes.byteLength ?? 0,
        ...(file ? { 'Content-Type': file.type } : {}),
        ...(status === 405 ? { Allow: 'GET, HEAD' } : {}),
      });
      response.end(request.method === 'HEAD' ? undefined : file?.bytes);
    });
    server.on('upgrade', (request, socket, head) => {
      const guest = guestOf(request);
      const verdict = judge(request, true, rules);
      if (!guest || !('upgrade' in verdict)) {
        guest?.wait(ANSWER_MS);
        refuse(socket, 'refuse' in verdict ? verdict.refuse : 400);
        return;
      }
      const source = verdict.upgrade;
      if (!guest.enter(rooms.upgraded, source)) return;
      wss.handleUpgrade(request, socket, head, (ws) => {
        ws.on('error', () => undefined);
        // From here on the greeting counts the seconds, and closes with a code.
        guest.wait(0);
        const link = wsLink(
          ws,
          {
            source,
            origin: rules.address.origin,
            openedAt: guest.openedAt,
            clock,
            aliveMs: options.aliveMs ?? ALIVE_MS,
          },
          {
            named: () => guest.enter(rooms.named, source),
            verified: guest.known,
          },
        );
        const gone = new Promise<void>((resolve) => ws.once('close', () => resolve()));
        links.set(link, gone);
        void gone.then(() => links.delete(link));
        options.accept(link);
      });
    });
  }

  async function close(): Promise<void> {
    const ended = servers.map(
      (server) => new Promise<void>((resolve) => void server.close(() => resolve())),
    );
    // A peer that said goodbye goes first. The time for it is short, and then its link cuts it.
    for (const link of links.keys()) link.close(CLOSE.again);
    await Promise.all(links.values());
    for (const socket of sockets) socket.destroy();
    await Promise.all(ended);
  }

  try {
    for (const bind of options.binds) {
      const server = makeServer(bind, options.certificate);
      serve(server);
      if (await openOne(server, bind, options)) servers.push(server);
    }
  } catch (error) {
    await close();
    throw error;
  }
  return {
    renew(certificate) {
      for (const server of servers)
        if ('setSecureContext' in server && typeof server.setSecureContext === 'function')
          server.setSecureContext({ ...certificate, minVersion: 'TLSv1.2' });
    },
    close,
  };
}
