import { createServer, request, type IncomingMessage, type ServerResponse } from 'node:http';
import type { Socket } from 'node:net';
import type { Duplex } from 'node:stream';
import { basicToken, httpResponse, keptHeaders, parseAuthority, refusal } from './http-head';
import { passReply } from './pass-reply';

/**
 * The HTTP half of the proxy (L09 §5.11). Node parses what the client sends. A plain request is
 * taken apart and sent again, so a second request on the same connection is judged by itself and
 * never reaches the first site with the proxy credentials (R4510). `CONNECT` stays a raw tunnel.
 */
export interface HttpSideDeps<S> {
  /** The open listener of these credentials. */
  lookup(token: string | null): S | null;
  /** Closing the listener has to end this client. */
  keep(state: S, client: Duplex): void;
  admit(state: S, host: string, port: number): boolean;
  /** `null` when the site did not answer or the listener closed meanwhile. */
  dial(state: S, host: string, port: number): Promise<Duplex | null>;
  tunnel(client: Duplex, upstream: Duplex, first: Buffer): void;
}

/** Sent without a body unless the client declares one. */
const NO_BODY = new Set(['GET', 'HEAD', 'DELETE', 'OPTIONS', 'TRACE']);

function framing(message: IncomingMessage): string[] {
  if (message.headers['transfer-encoding'] !== undefined) return ['Transfer-Encoding', 'chunked'];
  if (message.headers['content-length'] !== undefined || NO_BODY.has(message.method ?? ''))
    return [];
  return ['Content-Length', '0'];
}

export function createHttpSide<S>(deps: HttpSideDeps<S>): { accept(client: Socket): void } {
  const authorised = (message: IncomingMessage, client: Duplex): S | null => {
    const state = deps.lookup(basicToken(message.headers['proxy-authorization']));
    if (state) deps.keep(state, client);
    return state;
  };

  async function forward(message: IncomingMessage, answer: ServerResponse): Promise<void> {
    const refuse = (...why: Parameters<typeof refusal>) => {
      const { status, headers, body } = refusal(...why);
      answer.writeHead(status, headers).end(body);
    };
    message.socket.setTimeout(0);
    const url = URL.parse(message.url ?? '');
    const plain = url?.protocol === 'http:' && !url.username && !url.password;
    const to = url && plain ? parseAuthority(url.host, 80) : null;
    if (!url || !to) return refuse(400, 'bad_request');
    const state = authorised(message, message.socket);
    if (!state) return refuse(407, 'credentials_required');
    if (!deps.admit(state, to.host, to.port)) return refuse(403, `blocked ${to.host}`);
    const site = await deps.dial(state, to.host, to.port);
    if (!site) return refuse(502, 'upstream_unreachable');
    const upstream = request({
      createConnection: () => site,
      method: message.method,
      path: `${url.pathname}${url.search}`,
      // The site sees the authority the policy allowed, never the client's own `Host` (which could
      // front another site on the same CDN; adv-m3 guardrails #20).
      headers: [
        ...['Host', url.host, ...keptHeaders(message, ['host', 'expect'])],
        ...[...framing(message), 'Connection', 'close'],
      ],
    });
    passReply(upstream, answer, () => refuse(502, 'upstream_unreachable'));
    message.pipe(upstream);
  }

  async function open(message: IncomingMessage, client: Duplex, first: Buffer): Promise<void> {
    const refuse = (...why: Parameters<typeof httpResponse>) =>
      void client.end(httpResponse(...why));
    const to = parseAuthority(message.url ?? '', null);
    if (!to) return refuse(400, 'bad_request');
    const state = authorised(message, client);
    if (!state) return refuse(407, 'credentials_required');
    if (!deps.admit(state, to.host, to.port)) return refuse(403, `blocked ${to.host}`);
    const site = await deps.dial(state, to.host, to.port);
    if (!site) return refuse(502, 'upstream_unreachable');
    // From here on both sides may be silent for as long as they like.
    message.socket.setTimeout(0);
    client.write('HTTP/1.1 200 Connection Established\r\n\r\n');
    deps.tunnel(client, site, first);
  }

  // It never listens: the proxy hands over each client that does not speak SOCKS.
  const server = createServer();
  server.on('request', (message, answer) => {
    forward(message, answer).catch(() => answer.destroy());
  });
  server.on('connect', (message, client, first) => {
    open(message, client, first).catch(() => client.destroy());
  });
  return {
    accept(client) {
      server.emit('connection', client);
      client.resume();
    },
  };
}
