import type { Duplex } from 'node:stream';
import { WebSocket, type RawData } from 'ws';
import { bareHost } from '@koda/contracts/security/ip';
import { KodaError, isKodaError, type Clock } from '../../kernel';
import { systemResolver, type HostResolver } from '../egress';
import { blocked } from '../guarded/address';
import type { ProxyConfig } from '../transport';
import { secureSocket } from '../transport';
import { pin } from './policy';

/**
 * One guarded WebSocket (L03 §5.11, R4300): `wss:` on 443 to an origin of the caller's list, on
 * the checked address, through the user's proxy, without redirects or compression. No error carries
 * the address, a header or what the peer sent.
 */

export interface SocketRequest {
  url: string;
  /** `https:` or `wss:` origins. The list comes from the catalogue, never from the peer. */
  origins: readonly string[];
  /** One message, in bytes. */
  maxBytes: number;
  signal: AbortSignal;
}

export interface GuardedSocket {
  /** The text messages in order. It ends when the socket closes. */
  readonly messages: AsyncIterable<string>;
  /** The peer's close code, 1006 when the connection was lost. */
  readonly closed: Promise<number>;
  send(text: string): void;
  close(code?: number): void;
}

export interface SocketTransport {
  open(request: SocketRequest): Promise<GuardedSocket>;
}

export interface SocketDeps {
  clock: Clock;
  resolver?: HostResolver | undefined;
  proxy?: ProxyConfig | undefined;
  testCa?: string | undefined;
}

export const HANDSHAKE_MS = 10_000;
/** What may wait to be read before the socket stops reading. */
const WAITING_BYTES = 4 * 1024 * 1024;
const WAITING_MESSAGES = 1_000;
const CLOSE_MS = 2_000;

/** The origin is compared before the name is resolved. */
function checkedUrl({ url: raw, origins }: SocketRequest): URL {
  const url = URL.parse(raw);
  if (!url || url.protocol !== 'wss:') throw blocked('scheme');
  if (url.port !== '' || url.username || url.password || url.hash) throw blocked('destination');
  const allowed = origins.some((origin) => URL.parse(origin)?.host === url.host);
  if (!allowed) throw blocked('destination');
  return url;
}

const textOf = (data: RawData) =>
  (Array.isArray(data) ? Buffer.concat(data) : Buffer.from(data as ArrayBuffer)).toString('utf8');

/** Pull side of the socket: it stops reading while too much waits. */
function inbox(ws: WebSocket) {
  const waiting: { text: string; size: number }[] = [];
  let size = 0;
  let wake: (() => void) | undefined;
  let ended = false;
  const signal = () => {
    wake?.();
    wake = undefined;
  };
  return {
    push(data: RawData) {
      const text = textOf(data);
      waiting.push({ text, size: text.length });
      size += text.length;
      if ((size > WAITING_BYTES || waiting.length > WAITING_MESSAGES) && !ws.isPaused) ws.pause();
      signal();
    },
    end() {
      ended = true;
      signal();
    },
    async *messages(): AsyncGenerator<string> {
      for (;;) {
        const next = waiting.shift();
        if (next) {
          size -= next.size;
          if (ws.isPaused && size <= WAITING_BYTES / 2 && waiting.length <= WAITING_MESSAGES / 2)
            ws.resume();
          yield next.text;
        } else if (ended) return;
        else await new Promise<void>((resolve) => (wake = resolve));
      }
    },
  };
}

function wrap(ws: WebSocket, clock: Clock, signal: AbortSignal): GuardedSocket {
  const queue = inbox(ws);
  let cancel = () => {};
  let own: number | undefined;
  const stop = () => ws.terminate();
  const closed = new Promise<number>((resolve) => {
    ws.once('close', (code: number) => {
      cancel();
      signal.removeEventListener('abort', stop);
      queue.end();
      resolve(own ?? code);
    });
  });
  // `ws` closes after an error. Its message can hold what the peer sent, so it stays here.
  ws.on('error', () => undefined);
  ws.on('message', (data, binary) => {
    if (binary) ws.close(1003);
    else queue.push(data);
  });
  if (signal.aborted) stop();
  else signal.addEventListener('abort', stop, { once: true });
  return {
    messages: queue.messages(),
    closed,
    send(text) {
      if (ws.readyState !== WebSocket.OPEN) throw new KodaError('net.unreachable');
      ws.send(text);
    },
    close(code = 1000) {
      if (ws.readyState === WebSocket.CLOSED || own !== undefined) return;
      own = code;
      // A paused socket would never see the answer of the peer.
      if (ws.isPaused) ws.resume();
      ws.close(code);
      cancel = clock.setTimer(CLOSE_MS, stop);
    },
  };
}

function handshake(url: URL, socket: Duplex, maxBytes: number, signal: AbortSignal) {
  return new Promise<WebSocket>((resolve, reject) => {
    const ws = new WebSocket(url, {
      createConnection: () => socket,
      perMessageDeflate: false,
      followRedirects: false,
      maxPayload: maxBytes,
    });
    const stop = () => ws.terminate();
    const fail = (error: KodaError) => {
      signal.removeEventListener('abort', stop);
      reject(error);
    };
    signal.addEventListener('abort', stop, { once: true });
    ws.once('unexpected-response', (_request, response) => {
      const status = response.statusCode ?? 0;
      stop();
      fail(status >= 300 && status < 400 ? blocked('redirect') : new KodaError('net.unreachable'));
    });
    ws.once('error', () => fail(new KodaError('net.unreachable')));
    ws.once('open', () => {
      signal.removeEventListener('abort', stop);
      // A message in the same packet as the answer waits until the reader is attached.
      ws.pause();
      resolve(ws);
    });
  });
}

export function createSocketTransport(deps: SocketDeps, closed: AbortSignal): SocketTransport {
  return {
    async open(request) {
      const url = checkedUrl(request);
      const life = AbortSignal.any([closed, request.signal]);
      const late = new AbortController();
      const signal = AbortSignal.any([life, late.signal]);
      signal.throwIfAborted();
      const cancel = deps.clock.setTimer(HANDSHAKE_MS, () => late.abort());
      let socket: Duplex | undefined;
      let abort = () => {};
      try {
        const stopped = new Promise<never>((_resolve, reject) => {
          abort = () => reject(new KodaError('rpc.cancelled'));
          signal.addEventListener('abort', abort, { once: true });
        });
        const origin = `https://${url.host}`;
        const work = (async () => {
          const target = await pin(
            new URL(origin),
            { kind: 'integration', origins: [origin] },
            deps.resolver ?? systemResolver,
          );
          signal.throwIfAborted();
          socket = await secureSocket(
            deps.proxy ?? {},
            { host: bareHost(url.hostname), address: target.address, port: target.port },
            deps.testCa,
            signal,
          );
          return handshake(url, socket, request.maxBytes, signal);
        })();
        work.catch(() => undefined);
        const ws = await Promise.race([stopped, work]);
        const open = wrap(ws, deps.clock, life);
        ws.resume();
        return open;
      } catch (error) {
        socket?.destroy();
        if (late.signal.aborted) throw new KodaError('net.timeout');
        if (life.aborted) throw new KodaError('rpc.cancelled');
        if (isKodaError(error) && error.code === 'net.ssrf_blocked') throw error;
        throw new KodaError('net.unreachable');
      } finally {
        cancel();
        signal.removeEventListener('abort', abort);
      }
    },
  };
}
