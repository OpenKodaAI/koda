import { Worker } from 'node:worker_threads';
import type { ZodType } from 'zod';
import { KodaError, type Clock } from '../kernel';
import type { LocalInference } from './runtime-ports';
import { MAX_BATCH, Results, type Work } from './worker-protocol';

export interface InferenceOptions {
  workerUrl: URL;
  clock: Clock;
  cacheDir: string;
  dbFile?: string;
}

// Serialize messages to a worker. A timeout discards that instance and its entire reply channel.
function channel(opts: InferenceOptions, reader: boolean) {
  let worker: Worker | undefined;
  type Job = () => Promise<void>;
  const urgent: Job[] = [];
  const normal: Job[] = [];
  let running: Promise<void> | undefined;
  let closed = false;
  let cancel: (() => void) | undefined;
  const failed = () => new KodaError('embedding.unavailable');
  async function stop() {
    const current = worker;
    worker = undefined;
    await current?.terminate();
  }
  function launch() {
    const w = new Worker(opts.workerUrl, {
      env: {},
      stdout: true,
      stderr: true,
      execArgv: [],
      resourceLimits: { maxOldGenerationSizeMb: 512 },
      workerData: { cacheDir: opts.cacheDir, ...(reader ? { dbFile: opts.dbFile } : {}) },
    });
    // Third-party diagnostics can contain paths or bytes. Expose only validated replies.
    w.stdout.resume();
    w.stderr.resume();
    w.on('error', () => {
      if (w === worker) {
        worker = undefined;
        cancel?.();
      }
    });
    w.on('exit', () => {
      if (w === worker) {
        worker = undefined;
        cancel?.();
      }
    });
    return w;
  }
  async function send<T>(work: Work, output: ZodType<T>, signal: AbortSignal): Promise<T> {
    if (closed || signal.aborted) throw failed();
    const w = (worker ??= launch());
    return new Promise<T>((resolve, reject) => {
      const finish = () => {
        timer();
        signal.removeEventListener('abort', abort);
        w.off('message', receive);
        cancel = undefined;
      };
      function abort() {
        finish();
        void stop().then(
          () => reject(failed()),
          () => reject(failed()),
        );
      }
      function receive(raw: unknown) {
        const parsed = output.safeParse(raw);
        if (!parsed.success) {
          abort();
          return;
        }
        finish();
        resolve(parsed.data);
      }
      const timer = opts.clock.setTimer(work.op === 'ocr' ? 60_000 : 120_000, abort);
      cancel = abort;
      signal.addEventListener('abort', abort, { once: true });
      w.once('message', receive);
      try {
        w.postMessage(work);
      } catch {
        abort();
      }
    });
  }
  function next() {
    const task = urgent.shift() ?? normal.shift();
    running = task?.().finally(next);
  }
  function schedule<T>(work: Work, output: ZodType<T>, signal: AbortSignal) {
    if (closed || signal.aborted || urgent.length + normal.length >= 64)
      return Promise.reject<T>(failed());
    return new Promise<T>((resolve, reject) => {
      const queue = work.op === 'embed' && work.mode === 'query' ? urgent : normal;
      const abort = () => {
        const index = queue.indexOf(task);
        if (index >= 0) queue.splice(index, 1);
        reject(failed());
      };
      const task = () => {
        signal.removeEventListener('abort', abort);
        return send(work, output, signal).then(resolve, reject);
      };
      signal.addEventListener('abort', abort, { once: true });
      queue.push(task);
      if (!running) next();
    });
  }
  return {
    schedule,
    async close() {
      closed = true;
      cancel?.();
      while (running) await running;
      await stop();
    },
  };
}

// Limit both padding and the wait before an interactive query can take priority.
const PASSAGE_SLICE = 8;
const PADDED_SLICE_CHARS = 512;
function nextSlice(texts: readonly string[], start: number) {
  let end = start + 1;
  let width = texts[start]?.length ?? 0;
  while (end < texts.length && end - start < PASSAGE_SLICE) {
    width = Math.max(width, texts[end]?.length ?? 0);
    if ((end - start + 1) * width > PADDED_SLICE_CHARS) break;
    end++;
  }
  return end;
}

export function createLocalInference(opts: InferenceOptions): LocalInference {
  const model = channel(opts, false);
  const query = channel(opts, true);
  const recognition = channel(opts, false);
  return {
    async embed(texts, mode, signal) {
      if (!texts.length || texts.length > MAX_BATCH) throw new KodaError('embedding.unavailable');
      const inputs = texts.slice();
      const vectors: Float32Array[] = [];
      while (vectors.length < inputs.length) {
        const start = vectors.length;
        const end = mode === 'query' ? inputs.length : nextSlice(inputs, start);
        const slice = inputs.slice(start, end);
        const batch = await model.schedule(
          { op: 'embed', texts: slice, mode },
          Results.embed,
          signal,
        );
        if (batch.length !== slice.length) throw new KodaError('embedding.unavailable');
        vectors.push(...batch);
      }
      return vectors;
    },
    ocr: (image, signal) =>
      recognition.schedule({ op: 'ocr', image: Uint8Array.from(image) }, Results.ocr, signal),
    ...(opts.dbFile
      ? { rank: (input, signal) => query.schedule({ op: 'rank', input }, Results.rank, signal) }
      : {}),
    async close() {
      await Promise.all([model.close(), query.close(), recognition.close()]);
    },
  };
}
