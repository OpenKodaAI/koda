import { basename, dirname } from 'node:path';
import { parentPort, workerData } from 'node:worker_threads';
import * as z from 'zod';
import { assetPath, cached } from './assets';
import { recognizer } from './ocr';
import { rank } from './ranking';
import { vectorAvailable } from '../db';
import { rankReader } from './rank-reader';
import { Request, type Work } from './worker-protocol';

const options = z
  .strictObject({ cacheDir: z.string().min(1), dbFile: z.string().min(1).optional() })
  .parse(workerData);

async function extractor() {
  const { env, pipeline } = await import('@huggingface/transformers');
  env.allowRemoteModels = false;
  env.allowLocalModels = true;
  env.useFSCache = false;
  env.useBrowserCache = false;
  env.useCustomCache = false;
  const root = assetPath(options.cacheDir, 'e5');
  if (!(await cached(options.cacheDir, 'e5'))) throw new Error('integrity');
  env.localModelPath = dirname(root);
  return pipeline('feature-extraction', basename(root), {
    device: 'cpu',
    dtype: 'q8',
    local_files_only: true,
    session_options: {
      intraOpNumThreads: 2,
      interOpNumThreads: 1,
      enableCpuMemArena: false,
      enableMemPattern: false,
    },
  });
}

const reader = options.dbFile ? rankReader(options.dbFile) : undefined;
parentPort?.once('close', () => reader?.close());
function search(work: Extract<Work, { op: 'rank' }>) {
  if (!reader) throw new Error('missing database');
  return reader.read((db) => {
    if (work.input.vector && !vectorAvailable(db)) delete work.input.vector;
    return db.transaction(() => rank(db, work.input))();
  });
}
let model: ReturnType<typeof extractor> | undefined;
let ocr: ReturnType<typeof recognizer> | undefined;

async function handle(work: Work) {
  switch (work.op) {
    case 'rank':
      return search(work);
    case 'embed': {
      const run = await (model ??= extractor());
      const output = await run(
        work.texts.map((s) => work.mode + ': ' + s),
        { pooling: 'mean', normalize: true },
      );
      if (!(output.data instanceof Float32Array) || output.data.length !== 384 * work.texts.length)
        throw new Error('dimensions');
      const data = output.data;
      return work.texts.map((_, i) => data.slice(i * 384, (i + 1) * 384));
    }
    case 'ocr': {
      const engine = await (ocr ??= recognizer(options.cacheDir));
      const result = await engine.recognize(Buffer.from(work.image));
      return result.data.text;
    }
  }
}
parentPort?.on('message', (raw: unknown) => {
  const work = Request.safeParse(raw);
  if (!work.success) {
    parentPort?.postMessage(null);
    return;
  }
  void handle(work.data)
    .then((value) => parentPort?.postMessage(value))
    .catch(() => parentPort?.postMessage(null));
});
