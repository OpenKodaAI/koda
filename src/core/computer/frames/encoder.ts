import { Worker } from 'node:worker_threads';
import type * as z from 'zod';
import { KodaError, workerEntry, type Clock } from '../../kernel';
import type { RawFrame, ScreenshotLimits } from '../ports';
import { EncodedFrame, EncodedPreview, EncodeReply, type EncodeTask } from './messages';

/** The pictures of every session go through one worker, one at a time. */
export interface FrameEncoder {
  frame(
    frame: RawFrame,
    limits: ScreenshotLimits,
    modelFormat: 'png' | 'webp' | 'jpeg',
  ): Promise<EncodedFrame>;
  preview(stored: Uint8Array): Promise<EncodedPreview>;
  close(): Promise<void>;
}

const TIMEOUT_MS = 10_000;
/** A raw picture of a large screen has 60 MB, so only a few may wait. */
export const MAX_WAITING = 8;
const entry = workerEntry(import.meta.url, 'worker.ts', 'frame-worker.js');

/** Retryable: the action did not begin. */
const failed = () => new KodaError('computer.capture_timeout');

function spawn(path: URL | string) {
  const worker = new Worker(path, {
    env: {},
    execArgv: [],
    stdout: true,
    stderr: true,
    resourceLimits: { maxOldGenerationSizeMb: 512, maxYoungGenerationSizeMb: 32, stackSizeMb: 4 },
  });
  worker.stdout.resume();
  worker.stderr.resume();
  worker.unref();
  return worker;
}

export function createFrameEncoder({
  clock,
  workerPath = entry,
}: {
  clock: Clock;
  workerPath?: URL | string;
}): FrameEncoder {
  let current: Worker | undefined;
  let closed = false;
  let waiting = 0;
  let tail: Promise<unknown> = Promise.resolve();

  async function drop(worker: Worker) {
    if (current === worker) current = undefined;
    await worker.terminate();
  }

  function obtain(): Worker {
    if (!current) {
      const worker = spawn(workerPath);
      const gone = () => {
        if (current === worker) current = undefined;
      };
      worker.on('error', gone);
      worker.on('exit', gone);
      current = worker;
    }
    return current;
  }

  function send(task: EncodeTask): Promise<unknown> {
    if (closed) return Promise.reject(failed());
    const worker = obtain();
    return new Promise((resolve, reject) => {
      const done = () => {
        cancel();
        worker.off('message', answer);
        worker.off('exit', lost);
        worker.off('error', lost);
      };
      const lost = () => {
        done();
        void drop(worker);
        reject(failed());
      };
      const answer = (message: unknown) => {
        const reply = EncodeReply.safeParse(message);
        if (!reply.success) return lost();
        done();
        if (reply.data.ok) resolve(reply.data.value);
        else reject(failed());
      };
      const cancel = clock.setTimer(TIMEOUT_MS, lost);
      worker.once('message', answer);
      worker.once('exit', lost);
      worker.once('error', lost);
      try {
        worker.postMessage(task);
      } catch {
        lost();
      }
    });
  }

  function run<T>(task: EncodeTask, schema: z.ZodType<T>): Promise<T> {
    if (closed || waiting >= MAX_WAITING) return Promise.reject(failed());
    waiting += 1;
    const result = tail
      .then(() => send(task))
      .then((value) => {
        const parsed = schema.safeParse(value);
        if (!parsed.success) throw failed();
        return parsed.data;
      })
      .finally(() => {
        waiting -= 1;
      });
    tail = result.catch(() => undefined);
    return result;
  }

  return {
    frame: (frame, limits, modelFormat) =>
      run({ task: 'frame', frame, limits, modelFormat }, EncodedFrame),
    preview: (stored) => run({ task: 'preview', stored }, EncodedPreview),
    async close() {
      closed = true;
      if (current) await drop(current);
    },
  };
}
