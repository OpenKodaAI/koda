import { connect, createServer, isIP, type Socket } from 'node:net';
import type { Duplex } from 'node:stream';
import { KodaError, ownListener, type Clock } from '../../kernel';

/** A port of this computer whose connections go somewhere else. Only this computer reaches it. */
export interface LocalPort {
  readonly port: number;
  /** Ends its connections too. */
  close(): void;
}

const LOOPBACK = '127.0.0.1';
const ANSWER_MS = 250;

/**
 * Some systems let two programs have one port, on different addresses. The second one would take
 * the visitors of the first.
 */
function answers(host: string, port: number, clock: Clock): Promise<boolean> {
  return new Promise((resolve) => {
    const socket = connect({ host, port });
    const settle = (answer: boolean) => {
      cancel();
      socket.destroy();
      resolve(answer);
    };
    const cancel = clock.setTimer(ANSWER_MS, () => settle(false));
    socket.once('connect', () => settle(true));
    socket.once('error', () => settle(false));
  });
}

function join(socket: Socket, stream: Duplex): void {
  const end = () => {
    socket.destroy();
    stream.destroy();
  };
  socket.on('error', end).on('close', end);
  stream.on('error', end).on('close', end);
  // Each side may stop sending and still receive.
  socket.pipe(stream);
  stream.pipe(socket);
}

/** Leads a connection that came over the link to a port of this computer. */
export function toLocalPort(port: number, stream: Duplex, host = LOOPBACK): void {
  join(connect({ host, port, allowHalfOpen: true }), stream);
}

/** Port 0 takes any free one. `host.local_port_unavailable` when the port has another owner. */
export async function openLocalPort(
  wanted: number,
  dial: () => Promise<Duplex>,
  clock: Clock,
): Promise<LocalPort> {
  const taken =
    wanted !== 0 &&
    (await Promise.all([LOOPBACK, '::1'].map((host) => answers(host, wanted, clock)))).includes(
      true,
    );
  if (taken) throw new KodaError('host.local_port_unavailable');
  const open = new Set<Socket>();
  const server = createServer({ allowHalfOpen: true, pauseOnConnect: true }, (socket) => {
    open.add(socket);
    socket.once('close', () => open.delete(socket));
    socket.on('error', () => socket.destroy());
    dial().then(
      (stream) => {
        if (socket.destroyed) return stream.destroy();
        join(socket, stream);
      },
      () => socket.destroy(),
    );
  });
  ownListener(server);
  await new Promise<void>((resolve, reject) => {
    server.once('error', () => reject(new KodaError('host.local_port_unavailable')));
    server.listen({ host: LOOPBACK, port: wanted, exclusive: true }, resolve);
  });
  // A failure later on belongs to one connection. The port itself stays.
  server.on('error', () => undefined);
  const address = server.address();
  return {
    port: typeof address === 'object' && address ? address.port : wanted,
    close() {
      server.close();
      for (const socket of open) socket.destroy();
    },
  };
}

const NAME = /^[a-z0-9_](?:[a-z0-9_-]*[a-z0-9_])?(?:\.[a-z0-9_](?:[a-z0-9_-]*[a-z0-9_])?)*\.?$/i;

/** An address or a name that a host can look up, in one spelling. `host.invalid` otherwise. */
export function remoteAddress(text: string): string {
  const host = text.replace(/^\[(.*)\]$/, '$1');
  if (isIP(host) === 0 && !NAME.test(host)) throw new KodaError('host.invalid');
  return host.toLowerCase();
}
