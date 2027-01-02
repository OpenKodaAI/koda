import { basename, dirname } from 'node:path';
import { parentPort, workerData } from 'node:worker_threads';
import { SPEECH_FILES } from './model';
import { Job, WorkerOptions } from './protocol';
import { speechFolder, verified } from './store';
import { holdsSound, samplesOf } from './wav';
import { loadWhisper } from './whisper';

/** Hears recordings with the model on the disk. It opens no connection (L14 §5.5.1). */
const { cacheDir } = WorkerOptions.parse(workerData);

class Damaged extends Error {}

async function load() {
  // Every byte is read before the runtime gets it, as the model of the memory does (L11 §5.11).
  if (!(await verified(cacheDir, SPEECH_FILES))) throw new Damaged();
  const root = speechFolder(cacheDir, SPEECH_FILES);
  return loadWhisper({ parent: dirname(root), name: basename(root) });
}

let model: ReturnType<typeof load> | undefined;
async function hear({ wav, language }: Job) {
  const samples = samplesOf(wav);
  if (!holdsSound(samples)) return '';
  const run = await (model ??= load());
  return run(samples, language);
}

parentPort?.on('message', (raw: unknown) => {
  const job = Job.safeParse(raw);
  if (!job.success) {
    parentPort?.postMessage({ failed: 'broken' });
    return;
  }
  void hear(job.data)
    .then((text) => parentPort?.postMessage({ text: text.slice(0, 65_536) }))
    .catch((error: unknown) => {
      model = undefined;
      parentPort?.postMessage({ failed: error instanceof Damaged ? 'damaged' : 'broken' });
    });
});
