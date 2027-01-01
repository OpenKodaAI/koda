import { describe, expect, it } from 'vitest';
import {
  ArchiveManifestSchema,
  ArchiveManifestSummarySchema,
  BackupIdSchema,
  BackupSchema,
  BlobIdSchema,
  ImportReportSchema,
  InspectImportResultSchema,
  JobSnapshotSchema,
  PathGrantSchema,
  SchemaHeadSchema,
  StorageStatsSchema,
  WIPE_RESULTS_MAX,
  WipeStepResultSchema,
} from './storage';
import { EVENT_CATALOGUE } from '../events';
import { PathGrantSchema as SharedPathGrantSchema } from '../schemas/path-grant';
import * as z from 'zod';

const ULID = '01JABCDEFGHJKMNPQRSTVWXYZ0';
const AT = '2026-12-11T03:00:00.000Z';
const HEAD = '20261214000100_db_blobs';

const stats = {
  dataDir: '/home/u/.koda',
  dbBytes: 1,
  walBytes: 0,
  blobsBytes: 0,
  blobCount: 0,
  backupsBytes: 0,
  logsBytes: 0,
  cacheBytes: 0,
  browserProfilesBytes: 0,
  mcpBytes: null,
  runtimeBytes: null,
  workspaceBytes: 0,
  freeDiskBytes: 10,
  diskState: 'ok',
};

describe('storage entities (L02 §3)', () => {
  it('storage.stats: M5 byte fields are null until measured, never invented', () => {
    expect(StorageStatsSchema.safeParse(stats).success).toBe(true);
    expect(StorageStatsSchema.safeParse({ ...stats, mcpBytes: 5, runtimeBytes: 7 }).success).toBe(
      true,
    );
    expect(StorageStatsSchema.safeParse({ ...stats, dbBytes: -1 }).success).toBe(false);
    expect(StorageStatsSchema.safeParse({ ...stats, diskState: 'unknown' }).success).toBe(false);
  });

  it('freeDiskBytes may be null (unmeasurable volume), never negative', () => {
    expect(StorageStatsSchema.safeParse({ ...stats, freeDiskBytes: null }).success).toBe(true);
    expect(StorageStatsSchema.safeParse({ ...stats, freeDiskBytes: -1 }).success).toBe(false);
  });

  it('a blob id is blb_ plus 64 lowercase hex characters', () => {
    const hex = 'a'.repeat(64);
    expect(BlobIdSchema.safeParse(`blb_${hex}`).success).toBe(true);
    expect(BlobIdSchema.safeParse(`blb_${'A'.repeat(64)}`).success).toBe(false);
    expect(BlobIdSchema.safeParse(`blb_${hex.slice(1)}`).success).toBe(false);
    expect(BlobIdSchema.safeParse(`blb_${ULID}`).success).toBe(false);
  });

  it('a backup id is opaque: no paths, no traversal', () => {
    expect(BackupIdSchema.safeParse('daily-2026-12-11').success).toBe(true);
    for (const bad of ['../koda.db', 'a/b', 'a\\b', 'x..y', '', '.hidden', 'a'.repeat(129)]) {
      expect(BackupIdSchema.safeParse(bad).success).toBe(false);
    }
  });

  it('lists every backup kind deleteBackup accepts (§3, §5.7)', () => {
    const base = { id: 'b1', bytes: 10, schemaHead: HEAD, appVersion: '0.2.0', createdAt: AT };
    for (const kind of [
      'pre-migrate',
      'pre-update',
      'daily',
      'manual',
      'pre-restore',
      'pre-import',
      'rolled-back',
    ]) {
      expect(BackupSchema.safeParse({ ...base, kind }).success).toBe(true);
    }
    expect(BackupSchema.safeParse({ ...base, kind: 'weekly' }).success).toBe(false);
  });

  it('schema heads follow the migration id format', () => {
    expect(SchemaHeadSchema.safeParse('20261211000000_kernel_init').success).toBe(true);
    expect(SchemaHeadSchema.safeParse('kernel_init').success).toBe(false);
  });

  it('a path grant is a token; a plain path is invalid input (L02 AC 42, L03 §5.8)', () => {
    expect(PathGrantSchema.safeParse('AbCdEfGhIjKlMnOpQrSt_-').success).toBe(true);
    for (const bad of ['/home/u/Koda.koda.zip', 'C:\\Users\\u\\x.zip', '~/x.zip', 'short']) {
      expect(PathGrantSchema.safeParse(bad).success).toBe(false);
    }
  });

  it('the manifest is format 1 with sha256 entries; the RPC summary drops the entry list', () => {
    const manifest = {
      format: 1,
      appVersion: '0.2.0',
      contractVersion: '0.2',
      schemaHead: HEAD,
      createdAt: AT,
      counts: { agents: 2 },
      entries: [{ path: 'db/koda.db', sha256: 'a'.repeat(64), bytes: 4096 }],
    };
    expect(ArchiveManifestSchema.safeParse(manifest).success).toBe(true);
    expect(ArchiveManifestSchema.safeParse({ ...manifest, format: 2 }).success).toBe(false);
    expect(
      ArchiveManifestSchema.safeParse({
        ...manifest,
        entries: [{ path: 'db/koda.db', sha256: 'XYZ', bytes: 1 }],
      }).success,
    ).toBe(false);
    const { entries: _entries, ...rest } = manifest;
    const summary = { ...rest, entryCount: 1, totalBytes: 4096 };
    expect(ArchiveManifestSummarySchema.safeParse(summary).success).toBe(true);
    expect(
      InspectImportResultSchema.safeParse({
        archiveId: 'AbCdEfGhIjKlMnOpQrSt_-',
        manifest: summary,
        warnings: [{ key: 'storage.import.older_schema', params: { head: HEAD } }],
        agents: [{ id: `agt_${ULID}`, name: 'Ada', sessions: 3 }],
      }).success,
    ).toBe(true);
  });

  it('warnings are message keys, not prose (L00 §4.5)', () => {
    const result = InspectImportResultSchema.safeParse({
      archiveId: 'AbCdEfGhIjKlMnOpQrSt_-',
      manifest: {},
      warnings: ['The archive is old'],
      agents: [],
    });
    expect(result.success).toBe(false);
  });

  it('import report carries source, endpoints and devicesRevoked (storage-secrets #24, #10)', () => {
    const report = {
      source: 'restore',
      importedAt: AT,
      disabled: [{ kind: 'trusted_folder', id: 'x', labelKey: 'storage.report.trusted_folder' }],
      endpoints: [{ connectionId: `prv_${ULID}`, baseUrl: 'https://llm.example.com/v1' }],
      devicesRevoked: 1,
    };
    expect(ImportReportSchema.safeParse(report).success).toBe(true);
    expect(ImportReportSchema.safeParse({ ...report, source: 'wipe' }).success).toBe(false);
    expect(
      ImportReportSchema.safeParse({ ...report, endpoints: [{ connectionId: 'x', baseUrl: 'y' }] })
        .success,
    ).toBe(false);
  });

  it('job snapshots use the jobs.status values of §2.2', () => {
    expect(JobSnapshotSchema.safeParse({ status: 'queued', progress: null }).success).toBe(true);
    expect(
      JobSnapshotSchema.safeParse({
        status: 'failed',
        progress: { done: 1, total: 4, phase: 'copy' },
        error: {
          code: 'storage.disk_full',
          retryable: true,
          message: { key: 'storage.disk_full' },
        },
      }).success,
    ).toBe(true);
    expect(JobSnapshotSchema.safeParse({ status: 'running', progress: null }).success).toBe(false);
  });

  it('caps wipe results at the same size in the result and in the storage.wiped event', () => {
    const row = { step: 'hooks', target: 't', ok: true };
    const results = (n: number) => Array.from({ length: n }, () => row);
    const resultSchema = z.array(WipeStepResultSchema).max(WIPE_RESULTS_MAX);
    const event = EVENT_CATALOGUE['storage.wiped'].payload;
    expect(WIPE_RESULTS_MAX).toBe(256);
    expect(resultSchema.safeParse(results(256)).success).toBe(true);
    expect(event.safeParse({ results: results(256) }).success).toBe(true);
    expect(resultSchema.safeParse(results(257)).success).toBe(false);
    expect(event.safeParse({ results: results(257) }).success).toBe(false);
  });

  it('L16 §5.7: only public revocation links can survive a wipe', () => {
    const row = {
      step: 'integrations',
      target: 'acc_1',
      ok: false,
      integrationId: 'github',
      revokeUrl: 'https://github.com/settings/tokens',
    };
    const event = EVENT_CATALOGUE['storage.wiped'].payload;
    expect(WipeStepResultSchema.parse(row)).toEqual(row);
    expect(event.parse({ results: [row] })).toEqual({ results: [row] });
    for (const revokeUrl of [
      'http://example.test/',
      'https://127.0.0.1/settings',
      'https://localhost/',
      'https://name@example.test',
      'https://example.test/#fragment',
      'https://example.test/?query',
    ]) {
      const unsafe = { ...row, revokeUrl };
      expect(WipeStepResultSchema.safeParse(unsafe).success).toBe(false);
      expect(event.safeParse({ results: [unsafe] }).success).toBe(false);
    }
  });
  it('re-exports the shared path grant schema', () => {
    expect(PathGrantSchema).toBe(SharedPathGrantSchema);
  });
});
