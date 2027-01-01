import type { WebSocket } from 'ws';
import type { Clock } from '../kernel';
import { CLOSE } from './close-codes';
import type { RemoteLink } from './ports';

/** How long a peer may take to answer a close before its connection is cut. */
const GOODBYE_MS = 500;
/** A phone that changed its network says no goodbye. Its old connection ends after two of these. */
export const ALIVE_MS = 30_000;

/** A WebSocket as a `RemoteLink`. After a close nothing goes in or out, whatever the peer does. */
export function wsLink(
  ws: WebSocket,
  options: {
    source: string | null;
    origin: string;
    openedAt: number;
    clock: Clock;
    aliveMs: number;
  },
  guest: { named(): boolean; verified(): void },
): RemoteLink {
  const { clock, aliveMs } = options;
  let closed = false;
  let heard = true;
  let cancelAlive: (() => void) | undefined;
  function watch(): void {
    cancelAlive = clock.setTimer(aliveMs, () => {
      if (!heard) return ws.terminate();
      heard = false;
      ws.ping();
      watch();
    });
  }
  const hear = () => {
    heard = true;
  };
  ws.on('pong', hear);
  ws.once('close', () => cancelAlive?.());
  return {
    source: options.source,
    origin: options.origin,
    openedAt: options.openedAt,
    send(message) {
      if (!closed) ws.send(message, { binary: true });
    },
    get bufferedAmount() {
      return ws.bufferedAmount;
    },
    close(code) {
      if (closed) return;
      closed = true;
      ws.close(code);
      cancelAlive?.();
      const cancel = clock.setTimer(GOODBYE_MS, () => ws.terminate());
      ws.once('close', cancel);
    },
    onMessage(listener) {
      ws.on('message', (data: Buffer, isBinary: boolean) => {
        if (closed) return;
        hear();
        // Everything here is encrypted, so a text message is not from a device.
        if (isBinary) listener(data);
        else this.close(CLOSE.policy);
      });
    },
    onClose(listener) {
      ws.once('close', () => {
        closed = true;
        listener();
      });
    },
    named: () => guest.named(),
    verified() {
      if (cancelAlive === undefined && !closed) watch();
      guest.verified();
    },
  };
}
