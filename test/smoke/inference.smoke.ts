import { createHash } from 'node:crypto';
import { mkdtemp, rm } from 'node:fs/promises';
import { availableParallelism, arch, cpus, platform, release, tmpdir, totalmem } from 'node:os';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { performance } from 'node:perf_hooks';
import sharp from 'sharp';
import { expect, it } from 'vitest';
import { realClock } from '../../src/core/kernel';
import {
  createLocalInference,
  installAssets,
  MODEL_BYTES,
  type LocalInference,
} from '../../src/core/memory';
import { createSystemGuardedFetch, modelDownloader } from '../../src/core/provider-net/guarded';

const mode = process.env['KODA_INFERENCE_PROBE'];
const pageText = ['A reunião começa às nove horas.', 'The meeting starts at nine.'] as const;
const corpus = Array.from(
  { length: 64 },
  (_, i) => `Reunião de projeto ${i} com a equipe de desenvolvimento.`,
);
const runs = 10;
const digest = (data: Buffer | string) => createHash('sha256').update(data).digest('hex');
const rss = () => process.memoryUsage.rss();
const now = () => performance.now();

async function page() {
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="1000" height="258"><rect width="100%" height="100%" fill="white"/><g fill="black" font-family="Arial,sans-serif" font-size="45"><text x="30" y="94">${pageText[0]}</text><text x="30" y="184">${pageText[1]}</text></g></svg>`;
  return sharp(Buffer.from(svg)).png().withMetadata({ density: 150 }).toBuffer();
}

async function fetchAssets(dir: string, signal: AbortSignal) {
  const net = createSystemGuardedFetch({
    clock: realClock,
    sessionPorts: { forSession: async () => [], all: async () => [] },
    kodaPorts: { list: () => [] },
    mediaAllowlist: { source: () => null },
  });
  try {
    const download = modelDownloader(net);
    for (const kind of ['ocr', 'e5'] as const)
      await installAssets(dir, kind, download, signal, () => {});
  } finally {
    net.close();
  }
}

function summary(ms: number[]) {
  const sorted = [...ms].sort((a, b) => a - b);
  const at = (p: number) => sorted[Math.ceil(ms.length * p) - 1];
  return { n: ms.length, medianMs: at(0.5), p95Ms: at(0.95) };
}

async function measure<T>(times: number[], op: () => Promise<T>) {
  const start = now();
  const result = await op();
  times.push(now() - start);
  return result;
}

async function recognize(local: LocalInference, image: Buffer, signal: AbortSignal) {
  const text = await local.ocr(image, signal);
  for (const token of ['reunião', 'meeting']) expect(text).toContain(token);
}

async function mixed(local: LocalInference, signal: AbortSignal, image?: Buffer) {
  const query: number[] = [],
    batch: number[] = [],
    ocr: number[] = [];
  const start = now();
  for (let i = 0; i < runs; i++) {
    const backfill = measure(batch, () => local.embed(corpus, 'passage', signal));
    const scanning = image ? measure(ocr, () => recognize(local, image, signal)) : undefined;
    const interactive = measure(query, () => local.embed([pageText[0]], 'query', signal));
    const [vectors] = await Promise.all([backfill, scanning, interactive]);
    expect(vectors).toHaveLength(corpus.length);
  }
  const textsPerSecond = (1000 * corpus.length * runs) / (now() - start);
  return {
    textsPerSecond,
    query: summary(query),
    batch: summary(batch),
    ...(image ? { ocr: summary(ocr) } : {}),
  };
}

async function measureWorker(local: LocalInference, signal: AbortSignal) {
  const image = await page();
  const startRss = rss();
  let peakRss = startRss;
  const sample = () => {
    peakRss = Math.max(peakRss, rss());
    cancel = realClock.setTimer(10, sample);
  };
  let cancel = realClock.setTimer(10, sample);
  try {
    const cold = now();
    const [q] = await local.embed([pageText[0]], 'query', signal);
    const coldMs = now() - cold;
    if (!q || q.length !== 384) throw new Error('Invalid query embedding');
    const vectors = await local.embed([pageText[1], 'A very cold ocean.'], 'passage', signal);
    const [match, other] = vectors.map((v) =>
      Array.from(q).reduce((sum, b, i) => sum + b * (v[i] ?? NaN), 0),
    );
    expect(match).toBeGreaterThan(other ?? NaN);
    const warm: number[] = [];
    for (let i = 0; i < 40; i++)
      await measure(warm, () => local.embed([corpus[i] ?? pageText[0]], 'query', signal));
    const baseline = await mixed(local, signal);
    const modelRss = rss();
    const modelPeakRss = peakRss;
    const ocrStart = now();
    await recognize(local, image, signal);
    const ocrColdMs = now() - ocrStart;
    const withOcr = await mixed(local, signal, image);
    return {
      platform: platform(),
      release: release(),
      arch: arch(),
      cpu: cpus()[0]?.model,
      cores: availableParallelism(),
      ram: totalmem(),
      node: process.version,
      assets: MODEL_BYTES,
      pageHash: digest(image),
      batchHash: digest(JSON.stringify(corpus)),
      match,
      other,
      coldMs,
      warm: summary(warm),
      baseline,
      ocrColdMs,
      withOcr,
      startRss,
      modelRss,
      modelPeakRss,
      peakRss,
      modelGrowth: modelRss - startRss,
    };
  } finally {
    cancel();
  }
}

it.runIf(mode === 'offline' || mode === 'fetch')(
  'measures bundled local inference with pinned assets',
  async ({ signal }) => {
    const fresh = mode === 'fetch';
    const cacheDir = fresh
      ? await mkdtemp(join(tmpdir(), 'koda-inference-'))
      : process.env['KODA_INFERENCE_CACHE'];
    if (!cacheDir) throw new Error('Set KODA_INFERENCE_CACHE to an isolated verified cache');
    const workerUrl = pathToFileURL(resolve('out/main/embedder-worker.js'));
    const local = createLocalInference({
      clock: realClock,
      workerUrl,
      cacheDir: resolve(cacheDir),
    });
    try {
      if (fresh) await fetchAssets(cacheDir, signal);
      const metrics = await measureWorker(local, signal);
      process.stdout.write('Inference ' + JSON.stringify(metrics) + '\n');
    } finally {
      await local.close();
      if (fresh) await rm(cacheDir, { recursive: true, force: true });
    }
  },
  180_000,
);
