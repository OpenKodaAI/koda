import { describe, expect, it } from 'vitest';
import { ContextSnapshotSchema } from '../entities/compaction';
import { ImportReviewSchema, ReviewTriggerSchema } from '../entities/agent-import';
import { contextDataMeta } from '../context-data-meta';
import { CHUNK_BYTES, UploadRefSchema } from '../entities/uploads';
import { SkillIdSchema } from '../entities/skills';
import { resolveMeta } from '../procedure-meta';
import { SendInputSchema } from './sessions';
import { PausedEstimateSchema, EmbeddingStatusSchema, MemoryEntrySchema } from '../entities/memory';
import { memoryContract } from './memory';
import { uploadsContract } from './uploads';
import { knowledgeContract } from './knowledge';
import { agentImportContract } from './agent-import';
import { artifactsContract } from './artifacts';

const ulid = '01JF0000000000000000000000';
const agentId = 'agt_' + ulid;
const uploadId = 'upl_' + ulid;
const blobId = 'blb_' + 'a'.repeat(64);

describe('L01 context data boundary', () => {
  it('preserves live compaction independently of a scheduled notice', () => {
    const queued = {
      limitTokens: 200_000,
      usedTokens: 170_000,
      autoCompactAt: 'auto',
      bufferTokens: 20_000,
      source: 'estimate',
      categories: [],
      canCompact: false,
      pendingCompaction: true,
    };
    expect(ContextSnapshotSchema.parse(queued)).toEqual(queued);
    const working = { ...queued, compacting: true, pendingCompaction: false };
    expect(ContextSnapshotSchema.parse(working)).toEqual(working);
    expect(ContextSnapshotSchema.safeParse({ ...queued, compacting: 1 }).success).toBe(false);
  });

  it.each(['skills.get', 'skills.file'] as const)(
    'L12 AC 18: %s binds draft reads to local approval changes',
    (path) => {
      const { accessFor, topics } = contextDataMeta[path];
      const review = { approvalId: 'apr_01JM0CK0000000000000000001' };
      expect(accessFor(review, undefined, 'local-desktop')).toBe('local-only');
      expect(topics(review)).toContain('guardrails');
      expect(accessFor({ version: 1 }, undefined, 'local-desktop')).toBe('remote-allowed');
      expect(topics({ version: 1 })).not.toContain('guardrails');
    },
  );

  it('distinguishes local-only, input-sensitive and ordinary calls', () => {
    const rows = Object.values(contextDataMeta).map(resolveMeta);
    expect(rows.filter((m) => m.kind === 'query')).toHaveLength(28);
    expect(rows.filter((m) => m.access === 'local-only')).toHaveLength(28);
    expect(rows.filter((m) => m.accessFor !== null)).toHaveLength(6);
    const tag = contextDataMeta['knowledge.addRepo'].accessFor;
    expect(tag({ source: { grant: '0'.repeat(22) } }, undefined, 'local-desktop')).toBe(
      'local-only',
    );
    expect(tag({ source: { url: 'https://example.org/repo' } }, undefined, 'local-desktop')).toBe(
      'remote-with-approval',
    );
    const media = contextDataMeta['knowledge.setMediaReading'].accessFor;
    expect(media({ reread: true }, undefined, 'local-desktop')).toBe('local-only');
    expect(media({ readImages: 'local' }, undefined, 'local-desktop')).toBe('remote-allowed');
    expect(media({ ocrModelId: 'ocr' }, undefined, 'local-desktop')).toBe('local-only');
  });
  it('bounds chunks by decoded bytes even when two lengths use equally long base64 strings', () => {
    const schema = uploadsContract.append['~orpc'].inputSchema;
    const append = (n: number) =>
      schema?.safeParse({
        uploadId,
        offset: 0,
        bytes: 'AAAA'.repeat(Math.floor(n / 3)) + (['', 'AA==', 'AAA='][n % 3] ?? ''),
      }).success;
    expect(append(CHUNK_BYTES)).toBe(true);
    expect(append(CHUNK_BYTES + 1)).toBe(false);
    expect(append(0)).toBe(false);
  });
  it('binds transcription choices to an attached upload and a qualified model id', () => {
    const send = {
      conversationId: 'cnv_' + ulid,
      uploadIds: [uploadId],
      text: '',
      delivery: 'queue',
    };
    const choice = { uploadId, modelId: 'prv_' + ulid + ':voice' };
    const check = (transcriptions: unknown[]) =>
      SendInputSchema.safeParse({ ...send, transcriptions }).success;
    expect(check([choice])).toBe(true);
    expect(check([choice, choice])).toBe(false);
    expect(check([{ ...choice, modelId: 'voice' }])).toBe(false);
    expect(check([{ ...choice, uploadId: 'upl_01JF0000000000000000000001' }])).toBe(false);
  });
  it('L14 §5.5 binds exactly 64 measured peaks to each attached recording once', () => {
    const send = {
      conversationId: 'cnv_' + ulid,
      uploadIds: [uploadId],
      text: '',
      delivery: 'queue',
    };
    const choice = { uploadId, waveform: Array<number>(64).fill(0.75) };
    const check = (waveforms: unknown[]) =>
      SendInputSchema.safeParse({ ...send, waveforms }).success;
    expect(check([choice])).toBe(true);
    expect(check([choice, choice])).toBe(false);
    expect(check([{ ...choice, uploadId: 'upl_01JF0000000000000000000001' }])).toBe(false);
    for (const waveform of [
      choice.waveform.slice(1),
      [...choice.waveform, 1],
      Array<number>(64).fill(1.1),
    ]) {
      expect(check([{ ...choice, waveform }])).toBe(false);
    }
  });
  it('bounds model progress and keeps download failure text out of status', () => {
    const status = { active: null, building: null, mode: 'text-only', download: 'not-asked' };
    const e5 = { bytes: 2, received: 0, ready: false, downloading: false };
    const check = (extra: unknown) =>
      EmbeddingStatusSchema.safeParse({ ...status, assets: { e5, ocr: extra } }).success;
    expect(check({ ...e5, error: 'embedding.integrity' })).toBe(true);
    expect(check({ ...e5, error: 'private diagnostic' })).toBe(false);
    expect(check({ ...e5, received: 3 })).toBe(false);
    expect(EmbeddingStatusSchema.safeParse(status).success).toBe(true);
  });
  it('requires a receipt even when a caller knows an existing file digest', () => {
    const input = { blobId, name: 'report', mime: 'text/plain', sizeBytes: 23, flags: {} };
    expect(UploadRefSchema.safeParse(input).success).toBe(false);
    expect(UploadRefSchema.safeParse({ ...input, uploadId }).success).toBe(true);
  });
  it('keeps provider OCR and transcription local-only even at first ingestion', () => {
    const uploads = [
      { uploadId, blobId, name: 'sheet.png', mime: 'image/png', sizeBytes: 200, flags: {} },
    ];
    const schema = knowledgeContract.addFiles['~orpc'].inputSchema;
    const base = { agentId, uploads };
    expect(schema?.parse(base)).toEqual(base);
    const access = resolveMeta(contextDataMeta['knowledge.addFiles']).accessFor;
    for (const opts of [
      { readImages: 'model' },
      { ocrModelId: 'test/model' },
      { transcribeMedia: true },
    ]) {
      const input = { ...base, ...opts };
      expect(schema?.parse(input)).toEqual(input);
      expect(access?.(input, undefined, 'local-desktop')).toBe('local-only');
    }
    expect(access?.({ ...base, readImages: 'local' }, undefined, 'local-desktop')).toBe(
      'remote-allowed',
    );
    expect(schema?.safeParse({ ...base, readImages: 'unknown' }).success).toBe(false);
  });
  it('L13 §5.2: echo a specific estimate without attributing it to other phases', () => {
    const estimateId = 'b'.repeat(64);
    const quote = {
      reason: 'confirm',
      tokens: 1000001,
      costMicro: null,
      purpose: 'embedding',
      modelId: 'encoder',
      estimateId,
    };
    expect(PausedEstimateSchema.parse(quote)).toEqual(quote);
    expect(PausedEstimateSchema.safeParse({ ...quote, purpose: 'other' }).success).toBe(false);
    const legacy = { id: 'kno_' + ulid, confirmEstimate: true };
    const schema = knowledgeContract.resume['~orpc'].inputSchema;
    expect(schema?.parse(legacy)).toMatchObject(legacy);
    expect(schema?.parse({ ...legacy, estimateId })).toMatchObject({ ...legacy, estimateId });
    expect(schema?.safeParse({ ...legacy, estimateId: 'x' }).success).toBe(false);
  });
  it('uses bounded pages, strict grants and versioned skill ids', () => {
    expect(memoryContract.list['~orpc'].inputSchema?.parse({})).toMatchObject({
      limit: 50,
      scope: 'both',
      status: 'active',
    });
    expect(
      artifactsContract.list['~orpc'].inputSchema?.safeParse({ agentId, limit: 201 }).success,
    ).toBe(false);
    expect(
      knowledgeContract.addFolder['~orpc'].inputSchema?.safeParse({ agentId, grant: '/tmp' })
        .success,
    ).toBe(false);
    expect(
      agentImportContract.importStage['~orpc'].inputSchema?.safeParse({
        grant: 'x'.repeat(22),
        path: 'a',
      }).success,
    ).toBe(false);
    expect(SkillIdSchema.safeParse('skl_builtin_web-research').success).toBe(true);
    expect(SkillIdSchema.safeParse('skl_builtin_../bad').success).toBe(false);
  });
  it('watches scoped collections without affecting sibling agents', () => {
    expect(contextDataMeta['memory.list'].topics({ agentId })).toEqual([
      'memory:agent:' + agentId,
      'memory:workspace',
    ]);
    expect(contextDataMeta['knowledge.list'].topics({ agentId })).toEqual(['knowledge:' + agentId]);
    expect(contextDataMeta['artifacts.list'].topics({ agentId })).toEqual(['artifacts:' + agentId]);
  });
});

it('keeps the optional stale flag on a memory without changing older entries', () => {
  const entry = {
    id: 'mem_' + ulid,
    kind: 'fact',
    title: 'Preference',
    content: 'Concise answers',
    source: 'user',
    scope: 'workspace',
    status: 'active',
    updatedAt: '2026-01-01T00:00:00.000Z',
    pinned: false,
    tainted: false,
    reviewedAt: null,
  };
  expect(MemoryEntrySchema.parse(entry)).toEqual(entry);
  expect(MemoryEntrySchema.parse({ ...entry, stale: true }).stale).toBe(true);
  expect(MemoryEntrySchema.safeParse({ ...entry, stale: 1 }).success).toBe(false);
});

it('permits portable archive review fields without account or webhook authority', () => {
  const fields = ImportReviewSchema.pick({
    conversationBytes: true,
    knowledge: true,
    routines: true,
  });
  const review = {
    conversationBytes: 0,
    knowledge: [{ name: 'Index', kind: 'file', origin: 'upload', location: '' }],
    routines: [
      {
        name: 'Summary',
        instruction: 'Summarize',
        trigger: { kind: 'event', source: 'koda', event: 'task.created' },
      },
    ],
  };
  expect(fields.parse(review)).toEqual(review);
  expect(fields.safeParse({ ...review, conversationBytes: -1 }).success).toBe(false);
  for (const key of ['accountId', 'payloadIsRequest', 'secretRef', 'webhookToken']) {
    expect(ReviewTriggerSchema.safeParse({ kind: 'webhook', [key]: 'x' }).success).toBe(false);
  }
});
