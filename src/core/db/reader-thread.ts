import { Worker } from 'node:worker_threads';
import { isKnownErrorCode } from '@koda/contracts/errors';
import { KodaError } from '../kernel';
import type { ReaderInit, ReaderReply, ReaderRequest } from './reads.ts';

export type ReadPage = Extract<ReaderReply, { ok: true }>;

/** One reader thread. It works on one job at a time. */
export interface Reader {
  nextId(): number;
  request(message: Exclude<ReaderRequest, { type: 'stop' }>): Promise<ReadPage>;
  /** Asks the job to end at its next check. */
  cancel(id: number): void;
  /**
   * Closes the connection and resolves when the thread is gone. `terminate()` is not used: it
   * waits for the running statement all the same, and it can abort the process while SQLite
   * starts (core/storage/measure-storage.ts).
   */
  stop(): Promise<void>;
}

/** `onExit(expected)` runs once, before the pending request fails. */
export function startReader(entry: URL, file: string, onExit: (expected: boolean) => void): Reader {
  const cancelled = new SharedArrayBuffer(Int32Array.BYTES_PER_ELEMENT);
  const flag = new Int32Array(cancelled);
  const worker = new Worker(entry, {
    workerData: { file, cancelled } satisfies ReaderInit,
    env: {},
    execArgv: [],
    stdout: true,
    stderr: true,
    resourceLimits: { maxOldGenerationSizeMb: 512 },
  });
  worker.stdout.resume();
  worker.stderr.resume();
  // An idle reader never keeps the process alive.
  worker.unref();
  let pending: { resolve: (page: ReadPage) => void; reject: (error: Error) => void } | undefined;
  let stopping = false;
  let reason = 'exit';
  let lastId = 0;

  worker.on('message', (reply: ReaderReply) => {
    const waiting = pending;
    pending = undefined;
    if (reply.ok) return waiting?.resolve(reply);
    const code = isKnownErrorCode(reply.code) ? reply.code : 'core.internal';
    waiting?.reject(new KodaError(code, { detail: reply.detail }));
  });
  worker.on('error', (error) => {
    reason = error instanceof Error ? error.message : 'unknown';
  });
  const gone = new Promise<void>((resolve) => {
    worker.once('exit', () => {
      onExit(stopping);
      pending?.reject(
        new KodaError('core.internal', { detail: `reader thread: ${reason}`, retryable: true }),
      );
      pending = undefined;
      resolve();
    });
  });

  return {
    nextId: () => ++lastId,
    request(message) {
      return new Promise((resolve, reject) => {
        pending = { resolve, reject };
        worker.postMessage(message);
      });
    },
    cancel(id) {
      Atomics.store(flag, 0, id);
    },
    stop() {
      if (!stopping) {
        stopping = true;
        Atomics.store(flag, 0, lastId);
        worker.ref();
        worker.postMessage({ type: 'stop' } satisfies ReaderRequest);
      }
      return gone;
    },
  };
}
