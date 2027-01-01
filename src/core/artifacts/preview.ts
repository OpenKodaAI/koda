import { Worker } from 'node:worker_threads';
import { ArtifactContentSchema, type ArtifactContent } from '@koda/contracts/entities/artifacts';
import { workerEntry, type Clock } from '../kernel';
import { VERSION_LIMIT } from './file-types';
import { MAX_INLINE_DOCUMENT, type InlineTask, type PreviewTask } from './preview-task';
import * as z from 'zod';

const inlineSchema = z.strictObject({
  html: z.string().max(MAX_INLINE_DOCUMENT),
  omitted: z.array(z.string().max(4096)).max(2001),
});

export function previewEntry(module: string) {
  return workerEntry(module, 'preview-worker.ts', 'artifact-preview.js');
}
const TIMEOUT = 10_000;
export type PreviewWorker = ReturnType<typeof createPreviewWorker>;

export function createPreviewWorker({
  clock,
  workerPath,
}: {
  clock: Clock;
  workerPath?: string | URL;
}) {
  let worker: Worker | undefined;
  let closed = false;
  let tail: Promise<void> | undefined;
  function spawn() {
    const active = new Worker(workerPath ?? previewEntry(import.meta.url), {
      env: {},
      execArgv: [],
      stdout: true,
      stderr: true,
      resourceLimits: { maxOldGenerationSizeMb: 256, maxYoungGenerationSizeMb: 32, stackSizeMb: 4 },
    });
    // Some third-party converters print document fragments. Keep them out of the Core log.
    active.stdout.resume();
    active.stderr.resume();
    active.on('error', () => {
      if (worker === active) worker = undefined;
    });
    active.on('exit', () => {
      if (worker === active) worker = undefined;
    });
    active.unref();
    return active;
  }
  function convert<T>(task: PreviewTask | InlineTask, schema: z.ZodType<T>, signal?: AbortSignal) {
    if (closed || signal?.aborted) return null;
    const active = (worker ??= spawn());
    return new Promise<T | null>((resolve) => {
      const cancel = clock.setTimer(TIMEOUT, fail);
      function cleanup() {
        cancel();
        signal?.removeEventListener('abort', fail);
        active.off('exit', fail);
        active.off('error', fail);
        active.off('message', accept);
      }
      function fail() {
        cleanup();
        if (active === worker) {
          worker = undefined;
          void active.terminate();
        }
        resolve(null);
      }
      function accept(result: unknown) {
        cleanup();
        const parsed = schema.safeParse(result);
        resolve(parsed.success ? parsed.data : null);
      }
      signal?.addEventListener('abort', fail, { once: true });
      active.once('message', accept);
      active.once('error', fail);
      active.once('exit', fail);
      try {
        active.postMessage(task, task.type === 'page-inline' ? [task.port] : []);
      } catch {
        fail();
      }
    });
  }
  function schedule<T>(start: () => Promise<T | null> | null) {
    const next = tail ? tail.then(start) : Promise.resolve(start());
    tail = next.then(
      () => {},
      () => {},
    );
    return next;
  }
  return {
    async run(task: PreviewTask, signal?: AbortSignal): Promise<ArtifactContent | null> {
      if (task.bytes.byteLength > VERSION_LIMIT) return null;
      return schedule(() => convert(task, ArtifactContentSchema, signal));
    },
    async inline(task: InlineTask) {
      return schedule(() => convert(task, inlineSchema));
    },
    async close() {
      closed = true;
      const active = worker;
      worker = undefined;
      await active?.terminate();
      await tail;
    },
  };
}
