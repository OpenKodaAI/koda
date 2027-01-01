import { Worker } from 'node:worker_threads';
import type * as z from 'zod';
import { workerEntry, KodaError, type Clock } from '../kernel';
import { Chunks, Clips, Tar, Rendered, type Request } from './worker-schema';
import type { Format } from './chunks';

const entry = workerEntry(import.meta.url, 'ingest-worker.ts', 'ingest-worker.js');
export function createIngestWorker(clock: Clock, path?: URL | string) {
  let active: Worker | undefined;
  let stopped = false;
  let pending = Promise.resolve();
  async function kill() {
    const last = active;
    active = undefined;
    await last?.terminate();
  }
  function spawn() {
    const w = new Worker(path ?? entry, {
      env: {},
      execArgv: [],
      stdout: true,
      stderr: true,
      resourceLimits: { maxOldGenerationSizeMb: 1024, stackSizeMb: 4 },
    });
    w.stdout.resume();
    w.stderr.resume();
    w.unref();
    const clear = () => {
      if (active === w) active = undefined;
    };
    w.on('exit', clear);
    w.on('error', clear);
    return w;
  }
  function send<T>(task: Request, schema: z.ZodType<T>, signal?: AbortSignal) {
    const result = pending.then(() => {
      if (stopped || signal?.aborted) throw new KodaError('rpc.cancelled');
      const worker = (active ??= spawn());
      return new Promise<T>((resolve, reject) => {
        const cancel = clock.setTimer(60_000, fail);
        function clear() {
          cancel();
          worker.off('exit', fail);
          worker.off('error', fail);
          worker.off('message', done);
          signal?.removeEventListener('abort', fail);
        }
        function fail() {
          clear();
          if (active === worker) void kill();
          reject(new KodaError(signal?.aborted ? 'rpc.cancelled' : 'knowledge.index_failed'));
        }
        function done(message: unknown) {
          clear();
          const out = schema.safeParse(message);
          if (out.success) resolve(out.data);
          else reject(new KodaError('knowledge.unsupported_type'));
        }
        worker.once('message', done);
        worker.once('exit', fail);
        worker.once('error', fail);
        signal?.addEventListener('abort', fail, { once: true });
        try {
          worker.postMessage(task);
        } catch {
          fail();
        }
      });
    });
    pending = result.then(
      () => {},
      () => {},
    );
    return result;
  }
  return {
    chunk: (text: string, title: string, format: Format, language = '', signal?: AbortSignal) =>
      send({ op: 'chunk', text, title, format, language }, Chunks, signal),
    render: (bytes: Uint8Array, page: number, signal?: AbortSignal) =>
      send({ op: 'render', bytes, page }, Rendered, signal),
    wav: (bytes: Uint8Array, signal?: AbortSignal) => send({ op: 'wav', bytes }, Clips, signal),
    tar: (bytes: Uint8Array, signal?: AbortSignal) => send({ op: 'tar', bytes }, Tar, signal),
    kill,
    async close() {
      stopped = true;
      await kill();
      await pending;
    },
  };
}
export type IngestWorker = ReturnType<typeof createIngestWorker>;
