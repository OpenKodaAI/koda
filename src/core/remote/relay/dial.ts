import type { Duplex } from 'node:stream';
import { WebSocket } from 'ws';
import { CONTROL_BYTES } from 'koda-relay/protocol';
import { KodaError, type Clock } from '../../kernel';

/**
 * The one connection of remote access that leaves this computer: `wss:` to the address that the user
 * typed, with a certificate that the system trusts (L24 §5.8). No redirect is followed, and an error
 * says nothing about the address.
 */

/** TLS to a host with a checked certificate, through the proxy of the user when there is one. */
export type ConnectTls = (
  target: { host: string; port: number },
  signal: AbortSignal,
) => Promise<Duplex>;

/** Until the relay answered the request for a WebSocket. */
const DIAL_MS = 10_000;

const unreachable = () => new KodaError('remote.relay_unreachable');

function upgrade(url: URL, socket: Duplex, signal: AbortSignal): Promise<WebSocket> {
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(url, {
      createConnection: () => socket,
      perMessageDeflate: false,
      followRedirects: false,
      maxPayload: CONTROL_BYTES,
    });
    const stop = () => ws.terminate();
    const done = () => signal.removeEventListener('abort', stop);
    signal.addEventListener('abort', stop, { once: true });
    // `ws` closes after an error. Its message can hold what the other end sent, so it stays here.
    ws.on('error', () => {
      done();
      reject(unreachable());
    });
    ws.once('open', () => {
      done();
      resolve(ws);
    });
  });
}

export async function dialRelay(
  relayUrl: string,
  deps: { clock: Clock; connect: ConnectTls },
  stopped: AbortSignal,
): Promise<WebSocket> {
  const url = new URL(`${relayUrl.replace(/\/+$/, '')}/v1/core`);
  url.protocol = 'wss:';
  const late = new AbortController();
  const signal = AbortSignal.any([stopped, late.signal]);
  const cancel = deps.clock.setTimer(DIAL_MS, () => late.abort());
  let abort = () => {};
  const ended = new Promise<never>((_resolve, reject) => {
    abort = () => reject(unreachable());
    signal.addEventListener('abort', abort, { once: true });
  });
  const work = (async () => {
    const host = url.hostname.replace(/^\[|\]$/g, '');
    const socket = await deps.connect({ host, port: Number(url.port) || 443 }, signal);
    if (!signal.aborted) return upgrade(url, socket, signal);
    socket.destroy();
    throw unreachable();
  })();
  work.catch(() => undefined);
  try {
    if (signal.aborted) throw unreachable();
    return await Promise.race([ended, work]);
  } catch {
    late.abort();
    throw unreachable();
  } finally {
    cancel();
    signal.removeEventListener('abort', abort);
  }
}
