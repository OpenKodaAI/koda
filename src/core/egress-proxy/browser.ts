import { createHash, timingSafeEqual } from 'node:crypto';
import { createServer, request, type IncomingMessage, type ServerResponse } from 'node:http';
import type { AddressInfo, Socket } from 'node:net';
import type { Duplex } from 'node:stream';
import { ownListener, type Logger } from '../kernel';
import { judgeAddress } from './browser-address';
import { httpResponse, keptHeaders, parseAuthority } from './http-head';
import { passReply } from './pass-reply';
import type {
  BrowserDialer,
  BrowserEgress,
  BrowserEgressEvents,
  BrowserListener,
  LentPort,
  TokenSource,
} from './ports';

/**
 * The way out of one browser (L23 §5.1, L09 §5.11). A browser takes no credentials in an address, so
 * each context has a server of its own and answers 407. The name is resolved here, every address is
 * judged and the connection goes to a judged address, so a name that changes its answer gains
 * nothing.
 *
 * Plain HTTP is taken apart and sent again by Node. A raw pipe would hand the credentials of a
 * second request on the same connection to the site.
 */
export interface BrowserEgressDeps {
  dialer: BrowserDialer;
  events: BrowserEgressEvents;
  killEngaged(): boolean;
  /** The ports Koda listens on. They are refused before `allowPrivate`. */
  ownPorts(): readonly number[] | Promise<readonly number[]>;
  /** The addresses of the interfaces of this computer. */
  ownAddresses(): ReadonlySet<string>;
  token: TokenSource;
  logger: Logger;
}

const USER = 'koda';
const LOOPBACK = '127.0.0.1';
/** A page can invent names without end. After this many, a refusal is no longer stored. */
const MAX_RECORDED = 200;
type Refusal = 'blocked' | 'unreachable';
type Route = { to: Duplex } | { refused: Refusal };

export function createBrowserEgress(deps: BrowserEgressDeps): BrowserEgress {
  return { openBrowser: (input) => openBrowser(deps, input) };
}

async function openBrowser(
  deps: BrowserEgressDeps,
  input: Parameters<BrowserEgress['openBrowser']>[0],
): Promise<BrowserListener> {
  const password = deps.token();
  const expected = Buffer.from(`Basic ${Buffer.from(`${USER}:${password}`).toString('base64')}`);
  const listeners = new Set<(blocked: { host: string; port: number }) => void>();
  const recorded = new Set<string>();
  const sockets = new Set<Duplex>();
  let closed = false;
  let proof: { host: string; answer: string; asked: boolean } | null = null;

  const known = (message: IncomingMessage) => {
    const given = Buffer.from(message.headers['proxy-authorization'] ?? '');
    return given.length === expected.length && timingSafeEqual(given, expected);
  };
  const refuse = (host: string, port: number, reason: 'ssrf' | 'killed'): Route => {
    if (!recorded.has(host) && recorded.size < MAX_RECORDED) {
      recorded.add(host);
      deps.events.blocked({ host, contextId: input.contextId, reason });
    }
    for (const listener of listeners) listener({ host, port });
    return { refused: 'blocked' };
  };
  const keep = <T extends Duplex>(socket: T): T => {
    sockets.add(socket);
    socket.once('close', () => sockets.delete(socket));
    socket.on('error', () => socket.destroy());
    return socket;
  };

  async function route(host: string, port: number): Promise<Route> {
    if (deps.killEngaged()) return refuse(host, port, 'killed');
    let addresses: readonly string[];
    try {
      addresses = await deps.dialer.resolve(host);
    } catch {
      return { refused: 'unreachable' };
    }
    if (addresses.length === 0) return { refused: 'unreachable' };
    const own = deps.ownAddresses();
    let lent: LentPort | undefined;
    let direct = false;
    for (const address of addresses) {
      const judged = judgeAddress(address, own);
      if (judged.kind === 'never') return refuse(host, port, 'ssrf');
      if (judged.kind !== 'open') {
        const answer = await input.allowPrivate({ host, address, port });
        if (!answer) return refuse(host, port, 'ssrf');
        if (answer !== true) {
          if (lent && lent.port !== answer.port) return refuse(host, port, 'ssrf');
          lent = answer;
          continue;
        }
        if (judged.local && (await deps.ownPorts()).includes(port))
          return refuse(host, port, 'ssrf');
      }
      direct = true;
    }
    // One name cannot mean this computer and another one.
    if (lent && (direct || !lent.live())) return refuse(host, port, 'ssrf');
    const targets = lent ? [LOOPBACK] : addresses;
    for (const address of targets) {
      const to = await deps.dialer.connect(address, lent?.port ?? port).catch(() => null);
      if (!to) continue;
      if (closed || deps.killEngaged()) {
        to.destroy();
        return { refused: 'unreachable' };
      }
      return { to: keep(to) };
    }
    return { refused: 'unreachable' };
  }

  async function forward(message: IncomingMessage, answer: ServerResponse) {
    const plain = (status: 400 | 403 | 407 | 502, headers: Record<string, string> = {}) =>
      answer.writeHead(status, { ...headers, connection: 'close' }).end();
    if (!known(message)) return plain(407, { 'proxy-authenticate': 'Basic realm="koda"' });
    const url = URL.parse(message.url ?? '');
    const target = url?.protocol === 'http:' ? parseAuthority(url.host, 80) : null;
    if (!url || !target) return plain(400);
    if (proof && !proof.asked && target.host === proof.host) {
      proof.asked = true;
      answer.writeHead(200, { 'content-type': 'text/plain', connection: 'close' });
      return answer.end(proof.answer);
    }
    const out = await route(target.host, target.port);
    if ('refused' in out) return plain(out.refused === 'blocked' ? 403 : 502);
    const upstream = request({
      createConnection: () => out.to,
      method: message.method,
      path: `${url.pathname}${url.search}`,
      headers: ['Host', url.host, ...keptHeaders(message, ['host']), 'Connection', 'close'],
      maxHeaderSize: 256 * 1024,
    });
    passReply(upstream, answer, () => plain(502));
    message.pipe(upstream);
  }

  async function tunnel(message: IncomingMessage, client: Duplex, first: Buffer) {
    keep(client);
    if (!known(message)) return client.end(httpResponse(407, 'credentials_required'));
    const target = parseAuthority(message.url ?? '', null);
    if (!target) return client.end(httpResponse(400, 'bad_request'));
    const out = await route(target.host, target.port);
    if ('refused' in out)
      return client.end(
        out.refused === 'blocked'
          ? httpResponse(403, 'blocked')
          : httpResponse(502, 'upstream_unreachable'),
      );
    if (client.destroyed) return out.to.destroy();
    client.once('close', () => out.to.destroy());
    out.to.once('close', () => client.destroy());
    client.write('HTTP/1.1 200 Connection Established\r\n\r\n');
    if (first.length > 0) out.to.write(first);
    client.pipe(out.to).pipe(client);
  }

  const server = ownListener(createServer({ maxHeaderSize: 256 * 1024, requestTimeout: 0 }));
  server.on('connection', (socket: Socket) => keep(socket));
  server.on('request', (message, answer) => {
    forward(message, answer).catch(() => answer.destroy());
  });
  server.on('connect', (message, client, first) => {
    tunnel(message, client, first).catch(() => client.destroy());
  });
  await new Promise<void>((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', resolve);
  });
  return {
    port: (server.address() as AddressInfo).port,
    username: USER,
    password,
    proof() {
      // `.invalid` never resolves (RFC 6761). A name takes no upper case and no underscore.
      const name = createHash('sha256').update(deps.token()).digest('hex').slice(0, 32);
      const made = { host: `koda-${name}.invalid`, answer: deps.token(), asked: false };
      proof = made;
      return { url: `http://${made.host}/`, answer: made.answer, asked: () => made.asked };
    },
    onBlocked(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    async close() {
      closed = true;
      listeners.clear();
      for (const socket of sockets) socket.destroy();
      if (server.listening) await new Promise<void>((resolve) => server.close(() => resolve()));
      deps.logger.debug('egress.browser_closed', { contextId: input.contextId });
    },
  };
}
