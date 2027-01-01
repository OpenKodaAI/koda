import { Worker } from 'node:worker_threads';
import type * as z from 'zod';
import { workerEntry, KodaError, type Clock } from '../kernel';
import {
  DocumentText,
  type DocumentFormat,
  Inspection,
  Raster,
  Result,
  Wave,
  type MediaTask,
  type Rendition,
} from './media-schema';

export interface MediaWorker {
  probe(bytes: Uint8Array, name: string, signal?: AbortSignal): Promise<Inspection>;
  inspect(bytes: Uint8Array, name: string, signal?: AbortSignal): Promise<Inspection>;
  image(bytes: Uint8Array, kind: Rendition, signal?: AbortSignal): Promise<Raster>;
  wave(bytes: Uint8Array, signal?: AbortSignal): Promise<Wave>;
  pdf(bytes: Uint8Array, pages?: number[], signal?: AbortSignal): Promise<string>;
  markdown(bytes: Uint8Array, format: DocumentFormat, signal?: AbortSignal): Promise<string>;
  close(): Promise<void>;
}

/**
 * A file that keeps its reader busy for longer is refused. On Windows the first text of an SVG makes
 * the list of the fonts, and that took more than ten seconds on a cold disk (R5674).
 */
const TIMEOUT_MS = 30_000;
const entry = workerEntry(import.meta.url, 'worker.ts', 'upload-worker.js');

function spawn(path: URL | string) {
  const worker = new Worker(path, {
    env: {},
    execArgv: [],
    stdout: true,
    stderr: true,
    resourceLimits: { maxOldGenerationSizeMb: 256, maxYoungGenerationSizeMb: 32, stackSizeMb: 4 },
  });
  // Converters may print untrusted document strings. Never forward their diagnostics to the Core.
  worker.stdout.resume();
  worker.stderr.resume();
  worker.unref();
  return worker;
}

export function createMediaWorker({
  clock,
  workerPath,
}: {
  clock: Clock;
  workerPath?: URL | string;
}): MediaWorker {
  let current: Worker | undefined;
  let tail = Promise.resolve();
  const close = async () => {
    const worker = current;
    current = undefined;
    await worker?.terminate();
  };
  function obtain() {
    if (!current) {
      const worker = spawn(workerPath ?? entry);
      const clear = () => {
        if (worker === current) current = undefined;
      };
      worker.on('error', clear);
      worker.on('exit', clear);
      current = worker;
    }
    return current;
  }
  function send(task: MediaTask, signal?: AbortSignal) {
    if (signal?.aborted) throw new KodaError('rpc.cancelled');
    const worker = obtain();
    return new Promise<unknown>((resolve, reject) => {
      function cleanup() {
        cancelTimeout();
        worker.off('message', finish);
        worker.off('exit', fail);
        worker.off('error', fail);
        signal?.removeEventListener('abort', fail);
      }
      function fail() {
        cleanup();
        if (worker === current) void close();
        reject(new KodaError(signal?.aborted ? 'rpc.cancelled' : 'upload.not_found'));
      }
      function finish(message: unknown) {
        const result = Result.safeParse(message);
        if (!result.success) return fail();
        cleanup();
        if (result.data.ok) resolve(result.data.value);
        else reject(new KodaError(result.data.code));
      }
      const cancelTimeout = clock.setTimer(TIMEOUT_MS, fail);
      signal?.addEventListener('abort', fail, { once: true });
      worker.once('message', finish);
      worker.once('exit', fail);
      worker.once('error', fail);
      try {
        worker.postMessage(task);
      } catch {
        fail();
      }
    });
  }
  // One parser at a time bounds the native image buffers as well as the worker heap.
  function run<T>(task: MediaTask, schema: z.ZodType<T>, signal?: AbortSignal): Promise<T> {
    const result = tail.then(async () => {
      const parsed = schema.safeParse(await send(task, signal));
      if (!parsed.success) throw new KodaError('upload.not_found');
      return parsed.data;
    });
    tail = result.then(
      () => undefined,
      () => undefined,
    );
    return result;
  }
  return {
    probe: (bytes, name, signal) =>
      run({ task: 'inspect', bytes, name, probe: true }, Inspection, signal),
    inspect: (bytes, name, signal) => run({ task: 'inspect', bytes, name }, Inspection, signal),
    image: (bytes, kind, signal) => run({ task: 'image', bytes, kind }, Raster, signal),
    wave: (bytes, signal) => run({ task: 'wave', bytes }, Wave, signal),
    pdf: (bytes, pages, signal) => run({ task: 'pdf', bytes, pages }, DocumentText, signal),
    markdown: (bytes, format, signal) =>
      run({ task: 'markdown', bytes, format }, DocumentText, signal),
    close,
  };
}
