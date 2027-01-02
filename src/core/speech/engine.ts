import { Worker } from 'node:worker_threads';
import { KodaError, type Clock } from '../kernel';
import type { SpeechEngine } from './ports';
import { Answer, Job, RATE } from './protocol';

/** The model keeps about a gigabyte of memory. After a pause in dictation it goes. */
const IDLE_MS = 5 * 60_000;
/** Loading, and then a computer that hears three times slower than a person speaks. */
const LOAD_MS = 60_000;
const SLOWEST = 3;
const WAITING = 8;

const unavailable = () => new KodaError('voice.unavailable');

/** One recording at a time in a worker of its own, which ends with a hang, an abort or a pause. */
export function createSpeechEngine(d: {
  workerUrl: URL;
  cacheDir: string;
  clock: Clock;
}): SpeechEngine {
  let worker: Worker | undefined;
  let closed = false;
  let waiting = 0;
  let last: Promise<unknown> = Promise.resolve();
  let pause: (() => void) | undefined;
  let interrupt: (() => void) | undefined;

  async function stop() {
    pause?.();
    const current = worker;
    worker = undefined;
    await current?.terminate();
  }

  function launch() {
    const w = new Worker(d.workerUrl, {
      env: {},
      stdout: true,
      stderr: true,
      execArgv: [],
      resourceLimits: { maxOldGenerationSizeMb: 1024 },
      workerData: { cacheDir: d.cacheDir },
    });
    // What the libraries print can hold paths. Only checked answers come out.
    w.stdout.resume();
    w.stderr.resume();
    const gone = () => {
      if (w !== worker) return;
      worker = undefined;
      interrupt?.();
    };
    w.on('error', gone);
    w.on('exit', gone);
    return w;
  }

  function send(job: Job, signal: AbortSignal | undefined): Promise<string> {
    if (closed || signal?.aborted) return Promise.reject(unavailable());
    pause?.();
    const w = (worker ??= launch());
    return new Promise<string>((resolve, reject) => {
      const end = () => {
        timer();
        signal?.removeEventListener('abort', abort);
        w.off('message', receive);
        interrupt = undefined;
      };
      const abort = () => {
        end();
        void stop().finally(() => reject(unavailable()));
      };
      const receive = (raw: unknown) => {
        const answer = Answer.safeParse(raw);
        if (!answer.success) return abort();
        end();
        pause = d.clock.setTimer(IDLE_MS, () => void stop());
        if ('text' in answer.data) return resolve(answer.data.text);
        reject(
          answer.data.failed === 'damaged' ? new KodaError('embedding.integrity') : unavailable(),
        );
      };
      const speech = (job.wav.byteLength / (RATE * 2)) * 1000;
      const timer = d.clock.setTimer(LOAD_MS + speech * SLOWEST, abort);
      interrupt = abort;
      signal?.addEventListener('abort', abort, { once: true });
      w.once('message', receive);
      w.postMessage(job);
    });
  }

  return {
    async transcribe(wav, language, signal) {
      const job = Job.safeParse({ wav: Uint8Array.from(wav), ...(language ? { language } : {}) });
      if (!job.success || closed || waiting >= WAITING) throw unavailable();
      waiting += 1;
      const turn = last.then(() => send(job.data, signal));
      last = turn.catch(() => undefined);
      try {
        return await turn;
      } finally {
        waiting -= 1;
      }
    },
    async release() {
      interrupt?.();
      await stop();
    },
    async close() {
      closed = true;
      interrupt?.();
      await last;
      await stop();
    },
  };
}
