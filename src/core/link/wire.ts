import { Buffer } from 'node:buffer';
import type { WebSocket } from 'ws';
import { LINK_LIMITS } from '@koda/contracts/link/shared';
import type { Clock } from '../kernel';

/** One WebSocket between two Cores (L24b §5.14), before and after the challenge. */
export interface Wire {
  send(message: string | Uint8Array): void;
  /** The next message, or undefined when no more will come. For the challenge, which takes turns. */
  next(): Promise<WireMessage | undefined>;
  /** Everything from here on, first what already waits. */
  onMessage(listener: (message: WireMessage) => void): void;
  ping(): void;
  onPong(listener: () => void): void;
  /** Says why, and cuts the connection when the other side does not answer. */
  close(code: number): void;
  /** Cuts it now. The other side may be gone without a word. */
  cut(): void;
  /** Settles with the code of the end. */
  readonly closed: Promise<number>;
}
export interface WireMessage {
  data: Buffer;
  text: boolean;
}

/** Why a side ended a link. Below 4000 are the codes of the protocol itself. */
export const LINK_CLOSE = { policy: 1008, auth: 4401, busy: 4409, shutdown: 4503 } as const;

/** Half a second is enough to answer a goodbye over any network that still works. */
const GOODBYE_MS = 500;
/** The body of a call may have the full size (L01 §5.10). Its id, path and kind come on top. */
export const WIRE_BYTES = LINK_LIMITS.messageBytes + 65_536;
/** Nobody sends more than this before the other side has looked at it. */
const WAITING = 32;

export function wireOf(ws: WebSocket, clock: Clock): Wire {
  const waiting: WireMessage[] = [];
  let listener: ((message: WireMessage) => void) | undefined;
  let turn: ((message: WireMessage | undefined) => void) | undefined;
  let open = true;
  const closed = new Promise<number>((resolve) => {
    ws.once('close', (code) => {
      open = false;
      turn?.(undefined);
      resolve(code);
    });
  });
  // The end tells enough. Without a listener an error would end the process.
  ws.on('error', () => undefined);
  ws.on('message', (raw: Buffer | ArrayBuffer | Buffer[], binary: boolean) => {
    if (!open) return;
    const data = Array.isArray(raw)
      ? Buffer.concat(raw)
      : raw instanceof ArrayBuffer
        ? Buffer.from(raw)
        : raw;
    const message = { data, text: !binary };
    if (listener) return listener(message);
    if (turn) {
      const take = turn;
      turn = undefined;
      return take(message);
    }
    if (waiting.length >= WAITING) return ws.terminate();
    waiting.push(message);
  });
  return {
    closed,
    send(message) {
      if (open) ws.send(message);
    },
    next() {
      const first = waiting.shift();
      if (first || !open) return Promise.resolve(first);
      return new Promise((resolve) => {
        turn = resolve;
      });
    },
    onMessage(next) {
      listener = next;
      for (const message of waiting.splice(0)) next(message);
    },
    ping() {
      if (open) ws.ping();
    },
    onPong: (pong) => void ws.on('pong', pong),
    close(code) {
      if (!open) return;
      open = false;
      ws.close(code);
      const cancel = clock.setTimer(GOODBYE_MS, () => ws.terminate());
      ws.once('close', cancel);
    },
    cut: () => ws.terminate(),
  };
}
