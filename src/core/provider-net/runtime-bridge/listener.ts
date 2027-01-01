import { Buffer } from 'node:buffer';
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import type { Duplex } from 'node:stream';
import { bindRuntimeEndpoint, type RuntimeForward } from './endpoint';
import * as z from 'zod';
import type { Clock, CancelTimer } from '../../kernel';
import {
  bytes,
  encode,
  mac,
  proof,
  random32,
  readBounded,
  reject,
  same,
  type Identity,
  type Random,
  type Challenge,
} from './proof';

interface ListenerDeps {
  clock: Clock;
  random: Random;
  processId: string;
  namespace?: string;
  socket?: string;
  helper?: boolean;
  forward?: RuntimeForward;
  rejected(count: number): void;
  crossSession(): void;
  handle(path: '/mcp' | '/pre-tool-use', body: unknown, signal: AbortSignal): Promise<string>;
}
const hello = z.strictObject({ v: z.literal(1), role: z.literal('client'), nonceC: bytes });
const response = z.strictObject({ proofC: z.string().max(64) });
const live = new Map<Identity, string>();
/** Connections that proved nothing yet. */
const UNPROVED = 4;
/**
 * The same on a port of a shared host, where other people can connect too. Each of them has one
 * second, so this holds all that fifty bad connections a second leave open (R4846).
 */
const UNPROVED_SHARED = 60;
const OPEN = 64;
type Channel = {
  cancel: CancelTimer;
  controller?: AbortController;
  challenge?: Challenge;
  proved: boolean;
  busy: boolean;
  used: boolean;
};
export async function listenRuntimeBridge(d: ListenerDeps) {
  const identity = { key: random32(d.random), processId: d.processId };
  const token = encode(identity);
  const namespace = d.namespace ?? 'local';
  const channels = new Map<Duplex, Channel>();
  const pending = new Set<Duplex>();
  let last = -Infinity,
    count = 0,
    closed = false;
  const current = () =>
    !closed && (!d.forward || (!d.forward.signal.aborted && d.forward.current()));
  function rejected() {
    count++;
    if (d.clock.now() - last < 60_000) return;
    last = d.clock.now();
    const n = count;
    count = 0;
    try {
      d.rejected(n);
    } catch {
      // Audit storage can be held. A rejected peer must never stop another session.
      count += n;
    }
  }
  function deadline(socket: Duplex, channel: Channel) {
    channel.cancel();
    channel.cancel = d.clock.setTimer(1000, () => {
      socket.destroy();
      rejected();
    });
  }
  function checkOtherSessions(pair: Challenge, proofC: string) {
    for (const [other, scope] of live) {
      if (other === identity || scope !== namespace) continue;
      if (same(proof({ ...identity, key: other.key }, pair, 'client'), proofC)) {
        d.crossSession();
        return;
      }
    }
  }
  function challenge(req: IncomingMessage, res: ServerResponse, c: Channel, body: Buffer) {
    if (c.proved || req.headers.authorization !== undefined) throw reject();
    const value: unknown = JSON.parse(body.toString());
    if (req.url === '/challenge' && !c.challenge) {
      const { nonceC } = hello.parse(value);
      const nonceS = random32(d.random);
      c.challenge = { nonceC, nonceS };
      res.end(
        JSON.stringify({
          nonceS: nonceS.toString('base64url'),
          proofS: proof(identity, c.challenge, 'server'),
        }),
      );
    } else if (req.url === '/proof' && c.challenge) {
      const { proofC } = response.parse(value);
      if (!same(proof(identity, c.challenge, 'client'), proofC)) {
        checkOtherSessions(c.challenge, proofC);
        throw reject();
      }
      c.proved = true;
      res.end('{}');
    } else throw reject();
    deadline(req.socket, c);
  }
  function admit(req: IncomingMessage) {
    const c = channels.get(req.socket);
    if (
      !c ||
      c.busy ||
      c.used ||
      !current() ||
      req.method !== 'POST' ||
      req.headers.origin !== undefined
    )
      throw reject();
    c.busy = true;
    return c;
  }
  function authenticate(req: IncomingMessage, c: Channel, path: string, body: Buffer) {
    const pair = c.challenge;
    if (pair) {
      if (!c.proved || !same(mac(identity, pair, 'req', path, body), req.headers['x-koda-auth']))
        throw reject();
    } else if (
      d.forward ||
      d.helper ||
      d.socket ||
      !same('Bearer ' + token, req.headers.authorization)
    )
      throw reject();
    return pair;
  }
  async function receive(req: IncomingMessage, res: ServerResponse) {
    const c = admit(req);
    const path = req.url;
    const isHandshake = path === '/challenge' || path === '/proof';
    if (d.forward && !isHandshake && !c.proved) throw reject();
    const body = await readBounded(req, isHandshake ? 1024 : 1_048_576);
    if (!current() || req.socket.destroyed) throw reject();
    if (isHandshake) {
      challenge(req, res, c, body);
      c.busy = false;
      return;
    }
    await dispatch(req, res, c, body);
  }
  async function dispatch(req: IncomingMessage, res: ServerResponse, c: Channel, body: Buffer) {
    const path = req.url;
    if (path !== '/mcp' && path !== '/pre-tool-use') throw reject();
    c.used = true;
    const pair = authenticate(req, c, path, body);
    const value: unknown = JSON.parse(body.toString('utf8'));
    c.cancel();
    pending.delete(req.socket);
    const controller = new AbortController();
    c.controller = controller;
    res.once('close', () => controller.abort());
    // The client waits through a human decision only after a proved peer accepts the body.
    if (pair) res.writeProcessing();
    const result = Buffer.from(await d.handle(path, value, controller.signal));
    if (controller.signal.aborted || !current()) throw reject();
    if (pair) res.setHeader('X-Koda-Auth', mac(identity, pair, 'res', path, result));
    if (!result.length) res.statusCode = 202;
    res.setHeader('Connection', 'close');
    res.setHeader('Content-Type', 'application/json');
    res.end(result);
  }
  const server = createServer((req, res) => {
    void receive(req, res).catch(() => {
      if (!res.destroyed && !res.headersSent) {
        res.writeHead(401, { Connection: 'close' });
        res.end();
      } else res.destroy();
      if (!closed) rejected();
    });
  });
  server.on('connection', (socket) => {
    const most = d.forward ? UNPROVED_SHARED : UNPROVED;
    if (closed || channels.size - pending.size >= OPEN || (!d.forward && pending.size >= most)) {
      socket.destroy();
      rejected();
      return;
    }
    if (pending.size >= most) {
      // The oldest one gives way, so that nobody keeps the CLI out by staying silent.
      const [oldest] = pending;
      if (oldest) {
        pending.delete(oldest);
        oldest.destroy();
      }
      rejected();
    }
    const c: Channel = { cancel: () => undefined, proved: false, busy: false, used: false };
    channels.set(socket, c);
    pending.add(socket);
    socket.once('close', () => {
      c.cancel();
      channels.delete(socket);
      pending.delete(socket);
    });
    deadline(socket, c);
  });
  const stop = () => {
    void close();
  };
  server.on('error', stop);
  d.forward?.signal.addEventListener('abort', stop, { once: true });
  async function close() {
    if (closed) return;
    closed = true;
    d.forward?.signal.removeEventListener('abort', stop);
    live.delete(identity);
    for (const [socket, c] of channels) {
      c.cancel();
      c.controller?.abort();
      socket.destroy();
    }
    identity.key.fill(0);
    if (server.listening) await new Promise<void>((resolve) => server.close(() => resolve()));
  }
  try {
    const endpoint = await bindRuntimeEndpoint(server, d, current);
    if (!current()) throw reject();
    live.set(identity, namespace);
    return {
      url:
        'socketPath' in endpoint
          ? 'unix:' + endpoint.socketPath
          : 'http://127.0.0.1:' + endpoint.port + '/mcp',
      port: 'port' in endpoint ? endpoint.port : null,
      token,
      close,
    };
  } catch {
    await close();
    throw reject();
  }
}
