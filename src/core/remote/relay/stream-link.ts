import type { WebSocket } from 'ws';
import { encodeStream } from 'koda-relay/protocol';
import type { RemoteLink } from '../ports';
import { RELAY_SOURCE } from '../source';

/** The socket of one device at the relay, as a link like every other one (L24 §5.8). */

const NOTHING = new Uint8Array(0);

export interface RelayStream {
  readonly link: RemoteLink;
  /** What the relay says about it. */
  data(payload: Uint8Array): void;
  closed(): void;
}

export function relayStream(
  ws: WebSocket,
  streamId: number,
  options: {
    origin: string;
    openedAt: number;
    /** This end closed it. */
    left(): void;
  },
): RelayStream {
  let open = true;
  let waiting = 0;
  const messages: ((message: Uint8Array) => void)[] = [];
  const closers: (() => void)[] = [];
  function end(): void {
    if (!open) return;
    open = false;
    for (const listener of closers) listener();
  }
  return {
    data(payload) {
      if (open) for (const listener of messages) listener(payload);
    },
    closed: end,
    link: {
      // An address would be the word of the relay, and it says none.
      source: RELAY_SOURCE,
      origin: options.origin,
      openedAt: options.openedAt,
      send(payload) {
        if (!open) return;
        waiting += payload.length;
        ws.send(encodeStream({ kind: 'data', streamId, payload }), () => {
          waiting -= payload.length;
        });
      },
      /** Of this device only: another one that is served first must not end it. */
      get bufferedAmount() {
        return waiting;
      },
      // The relay hands on the number and never a reason.
      close(code) {
        if (!open) return;
        ws.send(encodeStream({ kind: 'close', streamId, code, payload: NOTHING }));
        options.left();
        end();
      },
      onMessage: (listener) => void messages.push(listener),
      onClose: (listener) => void closers.push(listener),
      verified() {
        if (open) ws.send(JSON.stringify({ type: 'stream-verified', streamId }));
      },
    },
  };
}
