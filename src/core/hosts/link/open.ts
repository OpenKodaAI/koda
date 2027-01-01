import { randomBytes } from 'node:crypto';
import type { Duplex } from 'node:stream';
import WebSocket, { type ClientOptions } from 'ws';
import { desktopServesContract, hostServesContract, type LinkMeta } from '@koda/contracts/link';
import { KodaError, type Clock, type Logger } from '../../kernel';
import {
  challengeHost,
  linkClient,
  linkRouter,
  LINK_CLOSE,
  openChannel,
  serveLink,
  WIRE_BYTES,
  wireOf,
  type LinkChannel,
} from '../../link';
import type { HomeServices, HostCalls } from './ports';

/** The desktop's end of one link (L24b §5.14 steps 2 to 5). */

const UPGRADE_MS = 10_000;

export interface OpenedLink {
  call: HostCalls;
  channel: LinkChannel;
  meta: LinkMeta;
}

/** A WebSocket over a stream that is open already. The address is never looked up. */
async function upgrade(stream: Duplex, clock: Clock, signal: AbortSignal): Promise<WebSocket> {
  const ws = new WebSocket('ws://koda-core.invalid/', {
    // The types of `ws` want a socket. It uses what every stream has.
    createConnection: (() => stream) as unknown as NonNullable<ClientOptions['createConnection']>,
    maxPayload: WIRE_BYTES,
    perMessageDeflate: false,
  });
  // `ws` gives the end after an error too, and the caller waits for the end.
  ws.on('error', () => undefined);
  let end = () => {};
  const cancel = clock.setTimer(UPGRADE_MS, () => end());
  const abort = () => end();
  signal.addEventListener('abort', abort, { once: true });
  try {
    await new Promise<void>((resolve, reject) => {
      end = () => {
        ws.terminate();
        stream.destroy();
        reject(new KodaError('host.offline'));
      };
      ws.once('open', () => resolve());
      ws.once('close', () => end());
    });
    return ws;
  } finally {
    cancel();
    signal.removeEventListener('abort', abort);
  }
}

export async function openLink(
  stream: Duplex,
  side: { key: Uint8Array; namespace: string; meta: LinkMeta; home: HomeServices },
  deps: { clock: Clock; logger: Logger; signal: AbortSignal },
): Promise<OpenedLink> {
  const { clock, logger, signal } = deps;
  if (signal.aborted) {
    stream.destroy();
    throw new KodaError('host.offline');
  }
  const wire = wireOf(await upgrade(stream, clock, signal), clock);
  const cut = () => wire.cut();
  signal.addEventListener('abort', cut, { once: true });
  if (signal.aborted) cut();
  void wire.closed.then(() => signal.removeEventListener('abort', cut));
  const meta = await challengeHost(wire, { ...side, clock, random: (size) => randomBytes(size) });
  const channel = openChannel(wire, clock);
  serveLink(channel, linkRouter(desktopServesContract, { home: side.home }, 'rpc.not_found'), {
    clock,
    logger,
  });
  return {
    channel,
    meta,
    call: linkClient(channel, hostServesContract, { clock, gone: 'host.offline' }),
  };
}

/** What a failed call means when it was the link that ended: the host may have said why. */
export async function endOf(channel: LinkChannel, error: unknown): Promise<unknown> {
  if (channel.calls.readyState === 1) return error;
  const code = await channel.closed;
  if (code === LINK_CLOSE.busy) return new KodaError('host.link_busy');
  if (code === LINK_CLOSE.auth) return new KodaError('host.link_auth_failed');
  return error;
}
