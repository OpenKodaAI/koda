import type { TerminalEvent, TerminalSnapshot } from '@koda/contracts/entities/terminals';
import { STREAM_LIMITS } from '@koda/contracts/rpc/feed';
import type { ConnectionCaller } from '@koda/contracts/rpc/connection-service';
import type { KodaOutputs } from '@koda/contracts/rpc';
import { toIso, type Clock, type CancelTimer } from '../kernel';
import type { SecretRedactor } from '../secrets';
import type { PtyControl } from './ports';

const MiB = 1024 * 1024;
type Chunk = Extract<TerminalEvent, { kind: 'output' }>;
type Frame = KodaOutputs['code']['attachTerminal'] extends AsyncIterator<infer F> ? F : never;
interface Credit {
  room(): { items: number; bytes: number };
  sent(seq: number, bytes: number): void;
  onAck(fn: () => void): () => void;
}
interface Reader {
  push(chunk: Chunk): void;
  lag(): number;
  wake(): void;
  stop(): void;
}
export type Screen = Pick<TerminalSnapshot, 'data' | 'seq'>;

type EndStatus = number | null | 'lost';
export function* terminalEnd(status: EndStatus, cursor = 0): Generator<Frame> {
  if (status !== 'lost') yield { type: 'items', items: [{ kind: 'exit', code: status }], cursor };
  yield { type: 'end', reason: 'completed' };
}

export function terminalOutput(clock: Clock, pty: PtyControl, redactor: SecretRedactor) {
  const replay: Chunk[] = [];
  const readers = new Set<Reader>();
  let bytes = 0,
    seq = 0,
    paused = false,
    stopping = false,
    ended: EndStatus | undefined,
    tail = '';
  function pressure() {
    const lag = stopping ? 0 : Math.max(0, ...Array.from(readers, (r) => r.lag()));
    if (!paused && lag >= 2 * MiB) {
      paused = true;
      pty.pause();
    }
    if (paused && lag < MiB / 2) {
      paused = false;
      pty.resume();
    }
  }
  function push(data: string) {
    // Compare the overlap too. A match spanning two writes must not be reconstructed at the client.
    const combined = tail + data;
    const clean = redactor.redact(combined);
    if (clean.hits) {
      const prior = redactor.redact(tail).text;
      data = clean.text.startsWith(prior) ? clean.text.slice(prior.length) : '[redacted]';
      if (Buffer.byteLength(data) > 65536) data = '[redacted]';
    }
    tail = combined.slice(-Math.max(16384, redactor.maxSecretLength()));
    const chunk: Chunk = { kind: 'output', seq: ++seq, data };
    replay.push(chunk);
    bytes += Buffer.byteLength(data);
    while (bytes > MiB) bytes -= Buffer.byteLength(replay.shift()?.data ?? '');
    for (const reader of readers) reader.push(chunk);
    pressure();
  }
  async function snapshot(lines?: number): Promise<Screen> {
    const screen = await pty.snapshot(lines);
    return { seq: screen.seq, data: redactor.redact(screen.data).text };
  }
  async function* attach(
    after: number | undefined,
    caller: ConnectionCaller & { stream?: { streamId: string | null; credit: Credit } },
  ): AsyncGenerator<Frame> {
    const { signal, stream } = caller;
    if (signal?.aborted) return;
    const credit = stream?.streamId ? stream.credit : undefined;
    const queue: Chunk[] = [];
    let lag = 0,
      stopped = false,
      heartbeat = false;
    let notify: (() => void) | undefined, timer: CancelTimer | undefined;
    function wake() {
      notify?.();
      notify = undefined;
    }
    function stop() {
      stopped = true;
      readers.delete(reader);
      pressure();
      wake();
    }
    const reader: Reader = {
      push(chunk) {
        queue.push(chunk);
        lag += Buffer.byteLength(chunk.data);
        wake();
      },
      lag: () => lag,
      wake,
      stop,
    };
    readers.add(reader);
    const off = credit?.onAck(wake);
    signal?.addEventListener('abort', stop, { once: true });
    function shift() {
      const chunk = queue.shift();
      if (chunk) lag -= Buffer.byteLength(chunk.data);
      pressure();
      return chunk;
    }
    try {
      let cursor = after ?? 0;
      if (after === undefined || after > seq || after < seq - replay.length) {
        // A replay tail can help a live reader but cannot replace a durable screen.
        const screen = await snapshot().catch(() => ({
          seq,
          data: replay.map((chunk) => chunk.data).join(''),
        }));
        if (stopped) return;
        cursor = screen.seq;
        while (queue[0] && queue[0].seq <= cursor) shift();
        yield { type: 'snapshot', value: { kind: 'snapshot', ...screen }, cursor };
      } else for (const chunk of replay) if (chunk.seq > cursor) reader.push(chunk);
      while (!stopped) {
        const chunk = queue[0];
        if (chunk) {
          const size = Buffer.byteLength(chunk.data);
          const room = credit?.room();
          if (!room || (room.items > 0 && room.bytes >= size)) {
            shift();
            cursor = chunk.seq;
            credit?.sent(cursor, size);
            yield { type: 'items', items: [chunk], cursor };
            continue;
          }
        } else if (ended !== undefined) {
          yield* terminalEnd(ended, cursor);
          return;
        }
        if (heartbeat) {
          heartbeat = false;
          yield { type: 'heartbeat', at: toIso(clock.now()) };
          continue;
        }
        await new Promise<void>((resolve) => {
          notify = resolve;
          timer = clock.setTimer(STREAM_LIMITS.heartbeatMs, () => {
            heartbeat = true;
            wake();
          });
        });
        timer?.();
      }
    } finally {
      stop();
      off?.();
      timer?.();
      signal?.removeEventListener('abort', stop);
    }
  }
  return {
    push,
    attach,
    snapshot,
    finish(code: EndStatus) {
      ended = code;
      tail = '';
      for (const reader of readers) reader.wake();
    },
    unblock() {
      stopping = true;
      pressure();
    },
  };
}
