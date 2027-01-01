import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { once } from 'node:events';
import { readFileSync } from 'node:fs';
import { availableParallelism, release } from 'node:os';
import { resolve } from 'node:path';
import { Worker } from 'node:worker_threads';

const workerFile = resolve('out/main/embedder-worker.js');
const queries = Array.from({ length: 9 }, (_, i) => 'recipient ' + i);
const passages = Array.from({ length: 2500 }, (_, i) => 'entry ' + i + '\nrecipient ' + (i % 100));
const digest = (data: Buffer | string) => createHash('sha256').update(data).digest('hex');
const rss = () => process.memoryUsage.rss();

async function request(worker: Worker, message: unknown): Promise<unknown> {
  const response = once(worker, 'message', { signal: AbortSignal.timeout(120_000) });
  worker.postMessage(message);
  return (await response)[0];
}

async function embed(worker: Worker, mode: 'passage' | 'query', texts: string[]) {
  const vectors = await request(worker, { op: 'embed', mode, texts });
  assert(Array.isArray(vectors) && vectors.length === texts.length);
  for (const v of vectors)
    assert(v instanceof Float32Array && v.length === 384 && v.every(Number.isFinite));
}

async function batch(worker: Worker, texts: string[]) {
  // Production splits short passages into groups of eight with at most 512 padded characters.
  assert(texts.every((text) => text.length <= 64));
  for (let i = 0; i < texts.length; i += 8) await embed(worker, 'passage', texts.slice(i, i + 8));
}

async function sample(worker: Worker) {
  const { used_heap_size, external_memory, total_physical_size } = await worker.getHeapStatistics();
  return { rss: rss(), used_heap_size, external_memory, total_physical_size };
}

async function measure(cacheDir: string) {
  const before = rss();
  const worker = new Worker(workerFile, {
    env: {},
    stdout: true,
    stderr: true,
    execArgv: [],
    resourceLimits: { maxOldGenerationSizeMb: 512 },
    workerData: { cacheDir },
  });
  worker.stdout.resume();
  worker.stderr.resume();
  try {
    // Rejection acknowledges a ready message loop without starting lazy E5 inference.
    assert.equal(await request(worker, null), null);
    const ready = await sample(worker);
    await embed(worker, 'query', queries.slice(0, 1));
    const first = await sample(worker);
    for (const query of queries.slice(1)) await embed(worker, 'query', [query]);
    const warm = await sample(worker);
    for (let i = 0; i < 640; i += 64) await batch(worker, passages.slice(i, i + 64));
    const tenBatches = await sample(worker);
    for (let i = 640; i < passages.length; i += 64) await batch(worker, passages.slice(i, i + 64));
    const full = await sample(worker);
    return { before, ready, first, warm, tenBatches, full };
  } finally {
    await worker.terminate();
  }
}

const cache = process.env['KODA_INFERENCE_CACHE'];
if (!cache) throw new Error('Set KODA_INFERENCE_CACHE to the verified offline E5 cache');
const metrics = await measure(resolve(cache));
process.stdout.write(
  JSON.stringify({
    ...metrics,
    closed: rss(),
    peakKiB: process.resourceUsage().maxRSS,
    platform: process.platform,
    release: release(),
    arch: process.arch,
    node: process.version,
    cpus: availableParallelism(),
    sampleHash: digest(JSON.stringify([queries, passages])),
    workerHash: digest(readFileSync(workerFile)),
  }) + '\n',
);
