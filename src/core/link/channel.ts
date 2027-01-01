import { Buffer } from 'node:buffer';
import { KodaError, rpcPipe, type Clock, type RpcSocket } from '../kernel';
import { LINK_CLOSE, WIRE_BYTES, type Wire } from './wire';

/**
 * A link after its challenge: both sides call each other over one connection (L24b §5.14 steps 5
 * and 6). The first byte of a message says whose call it belongs to.
 */
const CALL = 1;
const ANSWER = 2;

export const PING_MS = 15_000;
export const SILENT_MS = 45_000;

/** What the RPC client uses of a WebSocket. */
export interface CallSocket {
  readonly readyState: number;
  send(data: string | ArrayBufferLike | ArrayBufferView): void;
  addEventListener(type: string, listener: (event: never) => void): void;
  removeEventListener(): void;
}

export interface LinkChannel {
  /** The calls of this side. */
  readonly calls: CallSocket;
  /** The calls of the other side, for the RPC server. */
  readonly served: RpcSocket;
  /** Whether the other side answers within this time. A dead connection does not say that it is dead. */
  answers(withinMs: number): Promise<boolean>;
  onPong(listener: () => void): void;
  close(code: number): void;
  /** For a side that is gone and hears no goodbye. */
  cut(): void;
  readonly closed: Promise<number>;
}

const flagged = (flag: number, message: Uint8Array) => Buffer.concat([Buffer.of(flag), message]);
const bytesOf = (data: string | ArrayBufferLike | ArrayBufferView): Uint8Array => {
  if (typeof data === 'string') return Buffer.from(data, 'utf8');
  return ArrayBuffer.isView(data)
    ? new Uint8Array(data.buffer, data.byteOffset, data.byteLength)
    : new Uint8Array(data);
};

export function openChannel(wire: Wire, clock: Clock): LinkChannel {
  let open = true;
  let heardAt = clock.now();
  const pongs = new Set<() => void>();
  const answers = new Set<(event: { data: Uint8Array }) => void>();
  const ends = new Set<() => void>();

  const served = rpcPipe(
    (text) => {
      if (text.byteLength >= WIRE_BYTES) return false;
      wire.send(flagged(ANSWER, text));
      return true;
    },
    () => wire.close(LINK_CLOSE.policy),
  );
  const calls: CallSocket = {
    get readyState() {
      return open ? 1 : 3;
    },
    send(data) {
      const bytes = bytesOf(data);
      // One call fails. The link and the others go on.
      if (bytes.byteLength >= WIRE_BYTES) throw new KodaError('rpc.payload_too_large');
      wire.send(flagged(CALL, bytes));
    },
    addEventListener(type, listener) {
      if (type === 'message') answers.add(listener as (event: { data: Uint8Array }) => void);
      if (type === 'close') ends.add(listener as () => void);
    },
    removeEventListener: () => undefined,
  };

  wire.onMessage(({ data, text }) => {
    if (!open) return;
    heardAt = clock.now();
    const message = data.subarray(1);
    if (!text && data[0] === CALL) return served.deliver(message);
    if (text || data[0] !== ANSWER) return wire.close(LINK_CLOSE.policy);
    for (const listener of answers) listener({ data: message });
  });
  wire.onPong(() => {
    heardAt = clock.now();
    for (const listener of pongs) listener();
  });

  let cancelPing: () => void;
  const ping = () => {
    cancelPing = clock.setTimer(PING_MS, () => {
      if (clock.now() - heardAt >= SILENT_MS) return wire.cut();
      wire.ping();
      ping();
    });
  };
  ping();
  const closed = wire.closed.then((code) => {
    open = false;
    cancelPing();
    served.closed();
    for (const listener of ends) listener();
    for (const set of [pongs, answers, ends]) set.clear();
    return code;
  });

  return {
    calls,
    served: served.socket,
    closed,
    close: (code) => wire.close(code),
    cut: () => wire.cut(),
    onPong: (listener) => void pongs.add(listener),
    async answers(withinMs) {
      let settle = (_alive: boolean) => {};
      const heard = new Promise<boolean>((resolve) => {
        settle = resolve;
      });
      const pong = () => settle(true);
      pongs.add(pong);
      const cancel = clock.setTimer(withinMs, () => settle(false));
      wire.ping();
      const alive = await Promise.race([heard, closed.then(() => false)]);
      cancel();
      pongs.delete(pong);
      return alive;
    },
  };
}
