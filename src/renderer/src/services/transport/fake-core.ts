import { Responder, newKeyPair, type KeyPair, type RandomBytes, type Transport } from '@koda/noise';

/** Tests only: a Core behind a WebSocket of the page, up to the texts of the channel (L24 §5.5). */

const bytes = new TextEncoder();
const plain = new TextDecoder();
export const testRandom: RandomBytes = (size) => crypto.getRandomValues(new Uint8Array(size));

class CoreSocket extends EventTarget {
  readyState = 0;
  binaryType = 'blob';
  readonly heard: string[] = [];
  /** Everything that a relay or a proxy sees of the phone. */
  readonly wire: Uint8Array[] = [];
  phoneKey: Uint8Array | undefined;
  private transport: Transport | undefined;
  constructor(
    readonly url: string,
    private readonly core: FakeCore,
  ) {
    super();
    queueMicrotask(() => this.opens());
  }
  private opens(): void {
    if (this.core.away) return this.closes(1006);
    this.readyState = 1;
    this.dispatchEvent(new Event('open'));
  }
  send(data: Uint8Array): void {
    this.wire.push(data);
    if (this.transport) {
      const message = this.transport.receive(data);
      if (message) this.heard.push(plain.decode(message));
      return;
    }
    if (this.core.stranger) return this.closes(4401);
    const { core } = this;
    const responder = new Responder({
      prologue: bytes.encode(`koda-remote-v1${core.origin}`),
      staticKey: core.key,
      random: testRandom,
    });
    try {
      this.phoneKey = responder.read(data).remotePublicKey;
    } catch {
      return this.closes(4401);
    }
    const { message, transport } = responder.write(bytes.encode(JSON.stringify(core.hello)));
    this.transport = transport;
    this.gives(message);
  }
  private gives(data: Uint8Array): void {
    this.dispatchEvent(new MessageEvent('message', { data: Uint8Array.from(data).buffer }));
  }
  says(text: string): void {
    for (const message of this.transport?.send(bytes.encode(text)) ?? []) this.gives(message);
  }
  close(): void {
    this.closes(1000);
  }
  closes(code: number): void {
    if (this.readyState === 3) return;
    this.readyState = 3;
    this.dispatchEvent(Object.assign(new Event('close'), { code }));
  }
}

export class FakeCore {
  readonly key: KeyPair = newKeyPair(testRandom);
  readonly sockets: CoreSocket[] = [];
  hello = { coreBuildId: 'build-1', contractVersion: '1.0.0' };
  /** Nobody answers. */
  away = false;
  /** A bare 4401, as for every key that the Core does not know (R4788). */
  stranger = false;
  constructor(readonly origin: string) {}
  readonly openSocket = (url: string): WebSocket => {
    const socket = new CoreSocket(url, this);
    this.sockets.push(socket);
    return socket as unknown as WebSocket;
  };
  get last(): CoreSocket {
    const socket = this.sockets.at(-1);
    if (!socket) throw new Error('nobody came');
    return socket;
  }
}

/** Timers that a test runs by hand. */
export function handTimers() {
  let serial = 0;
  const waiting = new Map<number, { run: () => void; ms: number }>();
  return {
    waiting: () => [...waiting.values()].map(({ ms }) => ms),
    run(ms?: number) {
      for (const [id, one] of [...waiting])
        if (ms === undefined || one.ms === ms) {
          waiting.delete(id);
          one.run();
        }
    },
    timers: {
      setTimeout(run: () => void, ms: number) {
        serial += 1;
        waiting.set(serial, { run, ms });
        return serial;
      },
      clearTimeout: (id: unknown) => void waiting.delete(id as number),
      now: () => 0,
    },
  };
}
export const settle = () => new Promise((resolve) => setTimeout(resolve, 0));
