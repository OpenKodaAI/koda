import { connect, createServer, Socket, type AddressInfo } from 'node:net';
import type { Duplex } from 'node:stream';

/**
 * The cable between a client and a server of the tests (R4469). It cuts, freezes and slows the
 * connection the way a network does: without a word to either side.
 */

export interface Link {
  /** The address the client uses, always on 127.0.0.1. */
  host: string;
  port: number;
  /** Connections made since the start, and those open now. */
  total(): number;
  open(): number;
  /** Ends every connection at once and, until `restore`, refuses new ones. */
  cut(options?: { refuse?: boolean }): void;
  /**
   * The client is cut, and the server hears nothing of it: its side stays open and silent, as after
   * a change of network. New connections work.
   */
  lose(): void;
  /** Nothing passes in either direction and nothing ends, as with a computer that sleeps. */
  freeze(): void;
  /** Ends a cut and a freeze. What waited while it was frozen passes now. */
  restore(): void;
  /** Holds each piece back for a while. */
  delay(ms: number): void;
  close(): Promise<void>;
}

export interface LinkTarget {
  host: string;
  port: number;
}

/** `to` is an address on this computer or a stream, such as one of `docker exec`. */
export async function startLink(to: LinkTarget | (() => Duplex)): Promise<Link> {
  const pairs = new Set<readonly [Socket, Duplex]>();
  let total = 0;
  let refuse = false;
  let frozen = false;
  let wait = 0;
  let waiting: (() => void)[] = [];
  /** Server sides whose client went away without a word. */
  const lost = new Set<Duplex>();

  function carry(from: Duplex, into: Duplex): void {
    const pass = (work: () => void) => {
      const run = () => (frozen ? void waiting.push(work) : work());
      if (wait > 0) setTimeout(run, wait).unref();
      else run();
    };
    from.on('data', (chunk: Buffer) =>
      pass(() => {
        if (into.destroyed || into.write(chunk)) return;
        from.pause();
        into.once('drain', () => from.resume());
      }),
    );
    from.on('end', () => pass(() => into.end()));
    from.on('error', () => undefined);
  }

  const server = createServer((socket) => {
    if (refuse) return void socket.destroy();
    total += 1;
    const far = typeof to === 'function' ? to() : connect(to);
    const pair = [socket, far] as const;
    // As OpenSSH does on its own side.
    for (const side of pair) if (side instanceof Socket) side.setNoDelay(true);
    pairs.add(pair);
    carry(socket, far);
    carry(far, socket);
    for (const side of pair)
      side.on('close', () => {
        pairs.delete(pair);
        for (const other of pair) if (!frozen && !lost.has(other)) other.destroy();
      });
  });
  await new Promise<void>((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', resolve);
  });
  const { port } = server.address() as AddressInfo;

  const drop = () => {
    for (const side of lost) side.destroy();
    lost.clear();
    for (const pair of [...pairs]) for (const side of pair) side.destroy();
    pairs.clear();
    waiting = [];
  };
  return {
    host: '127.0.0.1',
    port,
    total: () => total,
    open: () => pairs.size,
    cut(options) {
      refuse = options?.refuse ?? true;
      frozen = false;
      drop();
    },
    lose() {
      for (const [client, far] of [...pairs]) {
        lost.add(far);
        client.destroy();
      }
      pairs.clear();
    },
    freeze() {
      frozen = true;
    },
    restore() {
      refuse = false;
      frozen = false;
      const pending = waiting;
      waiting = [];
      for (const work of pending) work();
    },
    delay(ms) {
      wait = ms;
    },
    async close() {
      frozen = false;
      drop();
      await new Promise<void>((resolve) => server.close(() => resolve()));
    },
  };
}
