import { RPCLink } from '@orpc/client/websocket';
import { createRetryingTransport, pageVisible, type RetryOptions } from './retrying-transport';
import type { Transport } from './types';

/** What the dev server's `kodaAttach()` plugin answers on `/__koda/attach` (L30 §5.1 rule 2). */
export interface AttachInfo {
  url: string;
  token: string;
}

/**
 * First message on a dev-attach socket: the token itself as a text frame (L01 §5.13; never in a
 * URL). Every later message is oRPC.
 */
export function devAttachAuthMessage(token: string): string {
  return token;
}

type SocketLike = Pick<
  WebSocket,
  'addEventListener' | 'removeEventListener' | 'send' | 'readyState' | 'close'
>;

export interface WsTransportOptions extends RetryOptions {
  /** Fetches the attach info; resolves `undefined` when the endpoint is not there (403, 404). */
  attachInfo: () => Promise<AttachInfo | undefined>;
  openSocket: (url: string) => SocketLike;
}

/**
 * The web target's `ws` transport for `?core=attach` (L30 §5.1): a loopback dev-attach Core over
 * WebSocket (L01 §5.13). Closes 4401/4403 are final (`unpaired`); any other close reconnects with
 * backoff, fetching a fresh token each time (the Core rotates it when a connection closes).
 */
export function createWsTransport(options: WsTransportOptions): Transport {
  return createRetryingTransport(({ open, ended }) => {
    let socket: SocketLike | undefined;
    let closed = false;
    void options
      .attachInfo()
      .catch(() => undefined)
      .then((info) => {
        if (closed) return;
        if (!info) return ended('unavailable');
        const ws = options.openSocket(info.url);
        socket = ws;
        ws.addEventListener('open', () => {
          ws.send(devAttachAuthMessage(info.token));
          open(new RPCLink({ websocket: ws }));
        });
        ws.addEventListener('close', (event) => {
          const { code } = event as CloseEvent;
          ended(code === 4401 || code === 4403 ? 'unpaired' : 'again');
        });
      });
    return {
      close() {
        closed = true;
        socket?.close();
      },
    };
  }, options);
}

/** Browser wiring of the dev-attach transport. */
export function browserWsOptions(): WsTransportOptions {
  return {
    attachInfo: async () => {
      const response = await fetch('/__koda/attach', { credentials: 'same-origin' });
      if (!response.ok) return undefined;
      const body = (await response.json()) as Partial<AttachInfo>;
      return typeof body.url === 'string' && typeof body.token === 'string'
        ? { url: body.url, token: body.token }
        : undefined;
    },
    openSocket: (url) => new WebSocket(url),
    onVisible: pageVisible,
  };
}
