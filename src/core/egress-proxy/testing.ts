import { connect, createServer, type Server, type Socket } from 'node:net';
import type { EgressApprovals, EgressDialer, EgressEvents, EgressPolicy } from './ports';

/** Test stand-ins for the ports the egress proxy consumes. Not exported from `index.ts`. */

/** G's policy: `allowed` hosts pass, `writeCapable` hosts are refused for a fetch-only run. */
export function fakePolicy(options: {
  allowed: readonly string[];
  writeCapable?: readonly string[];
  killed?: boolean;
}): EgressPolicy & { asked: string[] } {
  const asked: string[] = [];
  return {
    asked,
    decide({ host, port }) {
      asked.push(`${host}:${port}`);
      if (options.killed) return { allow: false, reason: 'killed', hostClass: 'write-capable' };
      if (options.allowed.includes(host)) return { allow: true };
      if (options.writeCapable?.includes(host)) {
        return { allow: false, reason: 'write_on_fetch_only', hostClass: 'write-capable' };
      }
      return { allow: false, reason: 'not_allowed', hostClass: 'write-capable' };
    },
  };
}

export function recordingApprovals(): EgressApprovals & {
  raised: { host: string; hostClass: string }[];
} {
  const raised: { host: string; hostClass: string }[] = [];
  return { raised, raise: ({ host, hostClass }) => raised.push({ host, hostClass }) };
}

export function recordingEvents(): EgressEvents & {
  blockedEvents: { host: string; reason: string }[];
} {
  const blockedEvents: { host: string; reason: string }[] = [];
  return { blockedEvents, blocked: ({ host, reason }) => blockedEvents.push({ host, reason }) };
}

/** An upstream on loopback that records what it receives and answers `upstream:<first line>`. */
export async function fakeUpstream(): Promise<{
  port: number;
  received: string[];
  close(): Promise<void>;
}> {
  return upstreamOn((socket, chunk) => socket.write(`upstream:${chunk.split('\r\n')[0] ?? ''}\n`));
}

async function upstreamOn(answer: (socket: Socket, chunk: string) => unknown) {
  const received: string[] = [];
  const sockets = new Set<Socket>();
  const server: Server = createServer((socket) => {
    sockets.add(socket);
    socket.on('data', (chunk) => {
      const text = chunk.toString('latin1');
      received.push(text);
      answer(socket, text);
    });
    socket.on('close', () => sockets.delete(socket));
    socket.on('error', () => {});
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const address = server.address();
  const port = address && typeof address === 'object' ? address.port : 0;
  return {
    port,
    received,
    close: () =>
      new Promise<void>((resolve) => {
        for (const socket of sockets) socket.destroy();
        server.close(() => resolve());
      }),
  };
}

/** A site on loopback that answers each request it can read and never closes the connection. */
export async function keepingSite(): ReturnType<typeof fakeUpstream> {
  return upstreamOn((socket, chunk) => {
    const requests = chunk.match(/^[A-Z]+ \S+ HTTP\/1\.1\r$/gm) ?? [];
    for (const _ of requests) socket.write('HTTP/1.1 200 OK\r\nContent-Length: 2\r\n\r\nok');
  });
}

/** A site on loopback that writes exactly these bytes after each piece it gets. */
export const rawSite = (answer: string): ReturnType<typeof fakeUpstream> =>
  upstreamOn((socket) => socket.write(Buffer.from(answer, 'latin1')));

/** Every allowed host is dialled at the fake upstream; `dialled` records the destinations. */
export function loopbackDialer(upstreamPort: number): EgressDialer & { dialled: string[] } {
  const dialled: string[] = [];
  return {
    dialled,
    connect(host, port) {
      dialled.push(`${host}:${port}`);
      return new Promise((resolve, reject) => {
        const socket = connect({ host: '127.0.0.1', port: upstreamPort });
        socket.once('connect', () => resolve(socket));
        socket.once('error', reject);
      });
    },
  };
}

/** Sends `bytes` to the proxy and resolves with everything received until `until` matches. */
export function exchange(
  port: number,
  steps: readonly (Buffer | string)[],
  until: (received: Buffer) => boolean,
): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    const socket = connect({ host: '127.0.0.1', port });
    let received = Buffer.alloc(0);
    let step = 0;
    const sendNext = () => {
      const next = steps[step];
      step += 1;
      if (next !== undefined) socket.write(next);
    };
    socket.once('connect', sendNext);
    socket.on('data', (chunk: Buffer) => {
      received = Buffer.concat([received, chunk]);
      if (until(received)) {
        socket.destroy();
        resolve(received);
      } else if (step < steps.length) {
        sendNext();
      }
    });
    socket.once('close', () => resolve(received));
    socket.once('error', reject);
  });
}

export function basic(token: string, user = 'koda'): string {
  return `Basic ${Buffer.from(`${user}:${token}`).toString('base64')}`;
}

export function tokenOf(proxyUrl: string): string {
  return decodeURIComponent(new URL(proxyUrl).password);
}
