import { vi } from 'vitest';
import { join } from 'node:path';
import { createStorage, type StorageDeps } from '../storage';
import { createSettingsRepository, createEventStore, createKernelMeta, MIGRATIONS } from '../db';
import { createDomainBus, seededRandom, KodaError, type FakeClock } from '../kernel';
import { createRedactor } from '../secrets';
import { createEmbeddings, type EmbeddingDeps, type EmbeddingProvider } from '../memory';
import { createMediaWorker } from '../uploads';
import type { UploadRef } from '@koda/contracts/entities/uploads';
import type { Id } from '@koda/contracts/ids';
import type { KnowledgeDeps } from './ports';
import { createIngestWorker } from './worker';

export const caller = { principal: 'local-desktop', clientId: 'desktop' } as const;
type Kernel = Pick<StorageDeps, 'db' | 'feed' | 'ids' | 'logger'> & {
  clock: FakeClock;
  dir: string;
  close(): void;
};
export function harness(
  t: Kernel,
  run: { agentId: Id<'agt'>; runId: Id<'run'> },
  end: (() => Promise<void>)[],
  offline?: Pick<EmbeddingDeps, 'cacheDir' | 'local' | 'estimateTokens'>,
  chargedOutput?: { path: string; cleanup(): void },
) {
  const shared = {
    ...t,
    meta: createKernelMeta(t),
    events: createEventStore(t),
    domainBus: createDomainBus(),
    random: seededRandom(8),
  };
  const outputDir = chargedOutput?.path ?? t.dir;
  if (chargedOutput) end.push(async () => chargedOutput.cleanup());
  let vectorBytes: (agentId: string) => { memory: number; knowledge: number } = () => ({
    memory: 0,
    knowledge: 0,
  });
  const app = createStorage({
    ...shared,
    dataDir: t.dir,
    randomToken: () => t.ids.ulid(),
    appVersion: 'test',
    migrations: MIGRATIONS,
    freeDiskBytes: () => undefined,
    bridge: {
      call: async () => {
        throw new KodaError('core.no_host');
      },
    },
    restart: { request: vi.fn() },
    settings: {
      workspaceFolder: async () => t.dir,
      backupAuto: () => false,
      backupKeep: () => 1,
      workspaceLimitBytes: () => 2 ** 30,
    },
    agentFolders: () => ({ outputDir, extraDirs: [], restrictToOutputDir: true }),
    pathsHeldOpen: () => [],
    vectorBytes: (agentId) => vectorBytes(agentId),
  });
  const quota = chargedOutput
    ? app.accounting
    : {
        applyDelta: vi.fn(),
        ensureMeasured: vi.fn(async () => {}),
        assertQuota: vi.fn(),
        reserve: () => ({ release: vi.fn() }),
        reserveWorkspace: () => ({ release: vi.fn() }),
      };
  const embed = vi.fn<EmbeddingProvider['embed']>(async ({ texts }) =>
    texts.map(() => new Float32Array(128).fill(1)),
  );
  const permit = vi.fn(async () => true);
  const estimateTokens = offline?.estimateTokens ?? ((text: string) => Math.ceil(text.length / 4));
  const passageTokens = vi.fn(estimateTokens);
  const settings = createSettingsRepository(t);
  const download = vi.fn<EmbeddingDeps['download']>();
  const embeddings = createEmbeddings({
    ...shared,
    settings,
    quota,
    estimateTokens,
    cacheDir: offline?.cacheDir ?? join(t.dir, 'cache'),
    vectorEnabled: true,
    local: offline?.local ?? { embed: vi.fn(), ocr: vi.fn(), close: vi.fn() },
    provider: {
      countPassage: () => passageTokens,
      profile: () => ({ revision: 'a', dimensions: 128, recallFloor: 0.35, vectorOnlyFloor: 0.5 }),
      estimateCost: () => 20,
      permit,
      embed,
    },
    download,
  });
  if (chargedOutput) vectorBytes = embeddings.vectorBytes;
  const media = createMediaWorker(t),
    worker = createIngestWorker(t.clock);
  end.push(async () => {
    app.stop();
    await app.runner.stop();
    await worker.close();
    await media.close();
    await embeddings.close();
    t.close();
  });
  const refs = new Map<string, UploadRef>();
  const claims: KnowledgeDeps['claims'] = {
    inspect(_, id) {
      const ref = refs.get(id);
      if (!ref) throw new KodaError('upload.not_found');
      return ref;
    },
    claim(tx, p, id, owner) {
      const ref = claims.inspect(p, id);
      app.blobs.addRef(tx, ref.blobId, owner);
      app.blobs.removeRef(tx, ref.blobId, { kind: 'upload', id });
      return ref;
    },
  };
  async function upload(name: string, mime: string, data: string | Uint8Array) {
    const uploadId = t.ids.next('upl');
    const blob = await app.blobs.put(
      typeof data === 'string' ? Buffer.from(data) : data,
      { kind: 'upload', id: uploadId },
      { mime },
    );
    const ref: UploadRef = {
      blobId: blob.id as UploadRef['blobId'],
      uploadId,
      sizeBytes: blob.sizeBytes,
      mime,
      name,
      flags: {},
    };
    refs.set(uploadId, ref);
    return ref;
  }
  const taint = { raise: vi.fn(), fileMarked: vi.fn(() => false), hasFileMark: vi.fn(() => false) };
  const paths = { redeem: vi.fn<KnowledgeDeps['paths']['redeem']>() };
  const link = vi.fn<KnowledgeDeps['link']>(async ({ url }) => ({
    status: 200 as const,
    url,
    mime: 'text/plain',
    bytes: Buffer.from('postal vocabulary'),
  }));
  const redactor = createRedactor();
  const d: KnowledgeDeps = {
    ...shared,
    embeddings,
    estimateTokens,
    worker,
    media,
    quota,
    claims,
    blobs: app.blobs,
    jobs: app.jobs,
    runner: app.runner,
    redactor,
    paths,
    taint,
    link,
    allowed: () => true,
    accounts: () => [],
    git: { read: vi.fn(), remove: vi.fn() },
    vision: () => true,
    recognise: vi.fn(async () => 'recognised invoice'),
    voicePaths: () => ({ transcription: 'fixture' }),
    transcribeSegment: vi.fn(async () => 'lecture'),
    demux: vi.fn(),
    permit: async () => true,
    estimateCost: () => 0,
  };
  const model = async () => {
    if (offline) settings.set('memory.embeddingDownloadAccepted', true, 'local-desktop');
    await embeddings.start();
    if (!offline)
      await embeddings.service.setEmbeddingModel(
        { kind: 'provider', providerId: t.ids.next('prv'), model: 'mock' },
        caller,
      );
    await embeddings.idle();
  };
  const drain = async () => {
    await app.runner.drain();
    await embeddings.idle();
  };
  return {
    d,
    redactor,
    app,
    run,
    t,
    query: { ...run, query: 'postal', limit: 8, mode: 'search' as const, external: false },
    model,
    passageTokens,
    download,
    embed,
    permit,
    paths,
    taint,
    link,
    upload,
    drain,
  };
}
