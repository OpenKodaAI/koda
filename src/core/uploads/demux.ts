import { Worker } from 'node:worker_threads';
import { workerEntry, KodaError, type Clock } from '../kernel';
import { Recording, Reply, type Clip } from './demux-schema';
import { FILE_BYTES } from './media-schema';

interface AudioInput {
  bytes: Uint8Array;
  mime: string;
  signal: AbortSignal;
}
const TIMEOUT = 60_000;
const source = import.meta.url.endsWith('.ts');
const entry = workerEntry(import.meta.url, 'audio-demux.ts', 'audio-demux.js');

function pull(worker: Worker, clock: Clock, signal: AbortSignal, data: unknown) {
  return new Promise<Reply>((resolve, reject) => {
    function finish(value: unknown) {
      cancelTimer();
      signal.removeEventListener('abort', fail);
      worker.off('message', finish);
      worker.off('exit', fail);
      worker.off('error', fail);
      const reply = Reply.safeParse(value);
      if (signal.aborted) reject(new KodaError('rpc.cancelled'));
      else if (!reply.success) reject(new KodaError('knowledge.unsupported_type'));
      else resolve(reply.data);
    }
    function fail() {
      finish(undefined);
    }
    const cancelTimer = clock.setTimer(TIMEOUT, fail);
    signal.addEventListener('abort', fail, { once: true });
    worker.once('message', finish);
    worker.once('error', fail);
    worker.once('exit', fail);
    try {
      worker.postMessage(data);
    } catch {
      fail();
    }
  });
}

export async function* demuxAudio(
  clock: Clock,
  { bytes, signal }: AudioInput,
  workerPath: URL | string = entry,
): AsyncGenerator<Clip> {
  if (signal.aborted) throw new KodaError('rpc.cancelled');
  if (bytes.byteLength > FILE_BYTES) throw new KodaError('knowledge.too_large');
  if (!bytes.byteLength) throw new KodaError('knowledge.unsupported_type');
  let worker: Worker | undefined;
  try {
    worker = new Worker(workerPath, {
      env: {},
      execArgv: source ? ['--experimental-strip-types'] : [],
      stdout: true,
      stderr: true,
      resourceLimits: { maxOldGenerationSizeMb: 512, maxYoungGenerationSizeMb: 32, stackSizeMb: 4 },
    });
    worker.stdout.resume();
    worker.stderr.resume();
    let stopped = false;
    const stop = () => {
      stopped = true;
    };
    worker.on('error', stop);
    worker.once('exit', stop);
    const abort = () => void worker?.terminate();
    signal.addEventListener('abort', abort, { once: true });
    try {
      // Never expose the source buffer's unrelated backing bytes to a parser.
      let request: unknown = Recording.parse({ bytes: Uint8Array.from(bytes) });
      for (;;) {
        if (signal.aborted) throw new KodaError('rpc.cancelled');
        if (stopped) throw new KodaError('knowledge.unsupported_type');
        const response = await pull(worker, clock, signal, request);
        if ('error' in response) throw new KodaError(response.error);
        if ('done' in response) return;
        yield response;
        request = 'next';
      }
    } finally {
      signal.removeEventListener('abort', abort);
    }
  } catch (error) {
    if (error instanceof KodaError) throw error;
    throw new KodaError('knowledge.unsupported_type');
  } finally {
    await worker?.terminate();
  }
}
