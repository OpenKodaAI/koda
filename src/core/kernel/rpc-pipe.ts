import { Buffer } from 'node:buffer';
import { KodaError } from './errors';

/** Text messages of the API over another channel. The API sees the part of `ws` that it uses. */
export interface RpcSocket {
  send(data: string | Uint8Array): void;
  addEventListener(type: 'message', listener: (event: { data: unknown }) => void): void;
  addEventListener(type: 'close', listener: () => void): void;
  once(type: 'close', listener: () => void): void;
}

/** `{ i, p: { s, b } }` is how oRPC writes an answer. Only the id is taken from the one it replaces. */
function tooLarge(message: string | Uint8Array): Uint8Array | undefined {
  const start = Buffer.from(
    typeof message === 'string' ? message.slice(0, 200) : message.subarray(0, 200),
  ).toString('utf8');
  // An answer has `p` right after the id. An item of a stream has a type there, and cannot fail alone.
  const id = /^\{"i":"([\w-]{1,64})","p"/.exec(start)?.[1];
  if (id === undefined) return undefined;
  const code = 'rpc.payload_too_large';
  const json = { defined: false, code, status: 413, message: code, data: new KodaError(code) };
  return Buffer.from(JSON.stringify({ i: id, p: { s: 413, b: { json, meta: [] } } }));
}

const EARLY = 32;

export interface RpcPipe {
  socket: RpcSocket;
  deliver(text: Uint8Array): void;
  closed(): void;
}

/** `send` returns false when the text is larger than one message may be (L01 §5.10). */
export function rpcPipe(send: (text: Uint8Array) => boolean, broken: () => void): RpcPipe {
  const messages = new Set<(event: { data: unknown }) => void>();
  const closes = new Set<() => void>();
  /** What came before the API listened. The other side sends as soon as it has proved itself. */
  const early: Uint8Array[] = [];
  let open = true;
  function listen(type: 'message', listener: (event: { data: unknown }) => void): void;
  function listen(type: 'close', listener: () => void): void;
  function listen(type: 'message' | 'close', listener: (event: { data: unknown }) => void): void {
    if (type === 'message') {
      messages.add(listener);
      for (const text of early.splice(0)) listener({ data: text });
    } else closes.add(() => listener({ data: undefined }));
  }
  return {
    socket: {
      // An answer that comes after the end is dropped, as a lost connection would drop it.
      send(data) {
        if (!open) return;
        if (send(typeof data === 'string' ? Buffer.from(data, 'utf8') : data)) return;
        const instead = tooLarge(data);
        if (!instead || !send(instead)) broken();
      },
      addEventListener: listen,
      once: (_type, listener) => void closes.add(listener),
    },
    deliver(text) {
      if (messages.size === 0 && open)
        return early.length < EARLY ? void early.push(text) : broken();
      for (const listener of messages) listener({ data: text });
    },
    closed() {
      if (!open) return;
      open = false;
      early.length = 0;
      for (const listener of closes) listener();
      messages.clear();
      closes.clear();
    },
  };
}
