import { request as httpsRequest } from 'node:https';
import type { IncomingMessage } from 'node:http';
import { connect, type Socket } from 'node:net';
import type { Readable } from 'node:stream';
import { connect as connectTls } from 'node:tls';
import { KodaError } from '../kernel';
import { createReader } from './reader';
import type { EgressListener, EgressProxy } from './ports';

/**
 * Streams one pinned file through the egress proxy (L23 §5.1, L24b §5.13): only `https`, only the host of the
 * address, with the address rule and the kill switch of L09 §5.11. The caller checks the size and the
 * hash. A mirror of a release redirects to its storage, so up to three moves are followed.
 */
export interface PinnedDownload {
  /** Rejects with `net.unreachable`. `close` ends the connection and its listener. */
  (url: string, signal: AbortSignal): Promise<{ body: Readable; close(): Promise<void> }>;
}

const MAX_MOVES = 3;
/** Without a byte for this long the connection is dead. */
const IDLE_MS = 60_000;

const unreachable = (detail: string) => new KodaError('net.unreachable', { detail });

export function createPinnedDownload(deps: {
  egress: Pick<EgressProxy, 'openMcp'>;
  /** Names its listeners at the proxy. */
  owner: string;
  /** Tests only: the certificate of a local server. */
  ca?: string;
}): PinnedDownload {
  return async (first, signal) => {
    let url = new URL(first);
    for (let moves = 0; moves <= MAX_MOVES; moves += 1) {
      if (url.protocol !== 'https:') throw unreachable('not https');
      const listener = await deps.egress.openMcp({
        serverId: deps.owner,
        hosts: [url.hostname],
      });
      let reply: IncomingMessage | undefined;
      try {
        reply = await get(url, listener, signal, deps.ca);
        const status = reply.statusCode ?? 0;
        if (status === 200) {
          const body = reply;
          return {
            body,
            async close() {
              body.destroy();
              await listener.close();
            },
          };
        }
        const { location } = reply.headers;
        const next = status >= 300 && status < 400 && location ? URL.parse(location, url) : null;
        if (!next) throw unreachable(`status ${status}`);
        url = next;
      } catch (error) {
        reply?.destroy();
        await listener.close();
        throw error instanceof KodaError ? error : unreachable('connection');
      }
      reply.destroy();
      await listener.close();
    }
    throw unreachable('too many redirects');
  };
}

async function get(url: URL, listener: EgressListener, signal: AbortSignal, ca?: string) {
  const tunnel = await openTunnel(url, listener, signal);
  const socket = connectTls({
    socket: tunnel,
    servername: url.hostname,
    ALPNProtocols: ['http/1.1'],
    ...(ca === undefined ? {} : { ca }),
  });
  return new Promise<IncomingMessage>((resolve, reject) => {
    const request = httpsRequest({
      createConnection: () => socket,
      host: url.hostname,
      path: `${url.pathname}${url.search}`,
      headers: { host: url.host, accept: '*/*', 'user-agent': 'Koda', connection: 'close' },
      signal,
    });
    request.once('response', resolve);
    request.once('error', reject);
    request.setTimeout(IDLE_MS, () => request.destroy(new Error('idle')));
    request.end();
  });
}

async function openTunnel(url: URL, listener: EgressListener, signal: AbortSignal) {
  const { username, password } = new URL(listener.proxyUrl);
  const auth = Buffer.from(`${username}:${decodeURIComponent(password)}`).toString('base64');
  const target = `${url.hostname}:${url.port || 443}`;
  const socket: Socket = connect({ host: '127.0.0.1', port: listener.port, signal });
  let failed = false;
  // Every later end of the tunnel reaches the request over TLS. This only keeps it from being thrown.
  socket.on('error', () => (failed = true));
  socket.setTimeout(IDLE_MS, () => socket.destroy());
  socket.write(
    `CONNECT ${target} HTTP/1.1\r\nHost: ${target}\r\nProxy-Authorization: Basic ${auth}\r\n\r\n`,
  );
  const reader = createReader(socket);
  const head = await reader.head();
  if (failed || !head?.toString('latin1').startsWith('HTTP/1.1 200 ')) {
    socket.destroy();
    throw unreachable('tunnel');
  }
  const rest = reader.rest();
  if (rest.length > 0) socket.unshift(rest);
  return socket;
}
