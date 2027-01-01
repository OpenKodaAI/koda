import { availableParallelism } from 'node:os';
import { deserialize } from 'node:v8';
import type { KodaErrorCode } from '@koda/contracts/errors';
import { KodaError, type Clock, type Logger } from '../kernel';
import type { ReadDefinition, StreamDefinition } from './reads.ts';
import { startReader, type Reader, type ReadPage } from './reader-thread';

/** A read that names no limit gets this one, from the request to the last page asked for. */
export const READ_TIMEOUT_MS = 30_000;
/** A thread that ignores a cancellation this long is replaced. */
export const READ_GRACE_MS = 5_000;
/** Threads without work close after this long. */
export const READER_IDLE_MS = 60_000;
const SLOW_READ_MS = 25;
const CRASH_WINDOW_MS = 60_000;
const MAX_CRASHES = 3;
/** Replaced threads whose statement has not ended. With this many, no thread is added. */
const MAX_STUCK = 2;

export interface ReadOptions {
  signal?: AbortSignal | undefined;
  /** `null`: no limit, for work whose time depends on the size of the file. A signal ends it. */
  timeoutMs?: number | null;
  /** The error of a read past its limit. */
  timeoutCode?: KodaErrorCode;
  /**
   * Work on the whole file that nobody looks at. One such read runs at a time, so a second thread
   * stays free for the reads of the screens.
   */
  background?: boolean;
}

/** Read-only queries on their own threads (L02 §5.3). They see every committed write. */
export interface ReaderPool {
  read<I, O>(definition: ReadDefinition<I, O>, input: I, options?: ReadOptions): Promise<O>;
  /** Pages in order. Leaving the loop ends the read. */
  stream<I, P>(
    definition: StreamDefinition<I, P>,
    input: I,
    options?: ReadOptions,
  ): AsyncGenerator<P, void>;
  /** Refuses new reads, ends the running ones and waits until no thread holds the database. */
  close(): Promise<void>;
}

export interface ReaderPoolDeps {
  file: string;
  /** The file that calls `serveReads` (core/host/reader-entry.ts). */
  entry: URL;
  clock: Clock;
  logger: Logger;
  size?: number;
}

export function createReaderPool({ file, entry, clock, logger, size }: ReaderPoolDeps): ReaderPool {
  let limit = size ?? (availableParallelism() > 1 ? 2 : 1);
  /** Each idle thread with the cancellation of its close timer. */
  const idle = new Map<Reader, () => void>();
  const busy = new Set<Reader>();
  const stuck = new Set<Reader>();
  const waiting: { take: (reader: Reader) => void; background: boolean }[] = [];
  /** The thread that does background work, also while it is stuck in it. */
  let background: Reader | undefined;
  const running = new Set<(error: Error) => void>();
  const crashes: number[] = [];
  let closed = false;

  function takeIdle(reader: Reader | undefined = [...idle.keys()].at(-1)): Reader | undefined {
    if (!reader) return undefined;
    idle.get(reader)?.();
    idle.delete(reader);
    return reader;
  }

  function spawn(): Reader {
    const reader = startReader(entry, file, (expected) => {
      takeIdle(reader);
      busy.delete(reader);
      stuck.delete(reader);
      if (background === reader) background = undefined;
      if (expected) return;
      const now = clock.now();
      crashes.push(now);
      while (now - (crashes[0] ?? now) > CRASH_WINDOW_MS) crashes.shift();
      if (crashes.length >= MAX_CRASHES) limit = 1;
      logger.warn('reader thread crashed', { crashes: crashes.length, limit });
      pump();
    });
    return reader;
  }

  /** Hands threads to the reads that wait, oldest first. */
  function pump(): void {
    while (!closed && busy.size < limit) {
      const at = waiting.findIndex((next) => !next.background || background === undefined);
      if (at < 0) return;
      const reader = takeIdle() ?? (stuck.size < MAX_STUCK ? spawn() : undefined);
      if (!reader) return;
      busy.add(reader);
      const [next] = waiting.splice(at, 1);
      if (next?.background) background = reader;
      next?.take(reader);
    }
  }

  function release(reader: Reader): void {
    if (background === reader) background = undefined;
    if ((!busy.delete(reader) && !stuck.delete(reader)) || closed) return;
    idle.set(
      reader,
      clock.setTimer(READER_IDLE_MS, () => {
        idle.delete(reader);
        void reader.stop();
      }),
    );
    pump();
  }

  /** The caller left, and the thread is still at work until `settled`. */
  function abandon(reader: Reader, id: number, settled: Promise<unknown>): void {
    reader.cancel(id);
    const cancelGrace = clock.setTimer(READ_GRACE_MS, () => {
      if (!busy.delete(reader)) return;
      stuck.add(reader);
      logger.warn('reader thread ignored a cancellation', { stuck: stuck.size });
      pump();
    });
    const done = () => {
      cancelGrace();
      release(reader);
    };
    settled.then(done, done);
  }

  /** Rejects when the caller aborts, the limit passes or the pool closes. */
  function limits(name: string, { signal, timeoutMs, timeoutCode }: ReadOptions) {
    let fail: (error: Error) => void = () => undefined;
    const failed = new Promise<never>((_, reject) => (fail = reject));
    failed.catch(() => undefined);
    const abort = () => fail(new KodaError('rpc.cancelled'));
    const cancelTimer =
      timeoutMs === null
        ? undefined
        : clock.setTimer(timeoutMs ?? READ_TIMEOUT_MS, () =>
            fail(new KodaError(timeoutCode ?? 'db.busy', { detail: `read ${name}` })),
          );
    running.add(fail);
    signal?.addEventListener('abort', abort, { once: true });
    if (closed || signal?.aborted) abort();
    return {
      failed,
      clear() {
        cancelTimer?.();
        running.delete(fail);
        signal?.removeEventListener('abort', abort);
      },
    };
  }

  async function acquire(failed: Promise<never>, background: boolean): Promise<Reader> {
    let take: (reader: Reader) => void = () => undefined;
    const granted = new Promise<Reader>((resolve) => (take = resolve));
    const mine = { take, background };
    waiting.push(mine);
    pump();
    try {
      return await Promise.race([failed, granted]);
    } catch (error) {
      const at = waiting.indexOf(mine);
      if (at >= 0) waiting.splice(at, 1);
      // Granted and refused in the same turn: the thread goes back unused.
      else void granted.then(release);
      throw error;
    }
  }

  async function* run(name: string, input: unknown, options: ReadOptions): AsyncGenerator<unknown> {
    const { failed, clear } = limits(name, options);
    let reader: Reader | undefined;
    let id = 0;
    let reply: Promise<ReadPage> | undefined;
    let open = false;
    try {
      reader = await acquire(failed, options.background === true);
      id = reader.nextId();
      reply = reader.request({ type: 'run', id, name, input });
      for (;;) {
        const { value, done, ms } = await Promise.race([failed, reply]);
        reply = undefined;
        open = !done;
        if (ms > SLOW_READ_MS) logger.info('slow read', { read: name, ms: Math.round(ms) });
        if (value) yield deserialize(value) as unknown;
        if (done) return;
        reply = reader.request({ type: 'next', id });
      }
    } finally {
      clear();
      if (reader) {
        const left = reader;
        const end = () => left.request({ type: 'end', id });
        // A page that was on its way can still arrive whole, with more to follow it.
        if (reply)
          abandon(
            left,
            id,
            reply.then(({ done }) => (done ? undefined : end())),
          );
        else if (open) abandon(left, id, end());
        else release(reader);
      }
    }
  }

  return {
    async read<I, O>({ name }: ReadDefinition<I, O>, input: I, options: ReadOptions = {}) {
      for await (const value of run(name, input, options)) return value as O;
      return undefined as O;
    },
    stream: <I, P>({ name }: StreamDefinition<I, P>, input: I, options: ReadOptions = {}) =>
      run(name, input, options) as AsyncGenerator<P, void>,
    async close() {
      closed = true;
      for (const fail of [...running]) fail(new KodaError('rpc.cancelled'));
      const readers = [...idle.keys(), ...busy, ...stuck];
      for (const cancel of idle.values()) cancel();
      idle.clear();
      await Promise.all(readers.map((reader) => reader.stop()));
    },
  };
}
