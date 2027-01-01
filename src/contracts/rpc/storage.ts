import { eventIterator, oc } from '@orpc/contract';
import * as z from 'zod';
import {
  AgentIdSchema,
  AppStorageStatsSchema,
  ARCHIVE_AGENTS_MAX,
  ArchiveIdSchema,
  BACKUP_LIST_MAX,
  BackupIdSchema,
  BackupSchema,
  ImportAgentsIncludeSchema,
  ImportReportSchema,
  InspectImportResultSchema,
  JobIdSchema,
  JobRefSchema,
  JobSnapshotSchema,
  PathGrantSchema,
  ProjectionSchema,
  StorageStatsSchema,
  WIPE_RESULTS_MAX,
  WipeStepResultSchema,
} from '../entities/storage';
import { USER_WAIT_TIMEOUT_MS, type ProcedureMeta } from '../procedure-meta';
import {
  OkSchema,
  StreamIdSchema,
  commandInput,
  commandResult,
  snapshotStreamFrame,
} from './common';

/**
 * L02 §3 (storage, jobs) and L26 §3 `app.storageStats`: the M1 procedures. Destructive commands
 * (`storage.restore`, `storage.import`, `storage.wipe`, `storage.export`, `storage.deleteBackup`)
 * are `local-only`, take a typed confirmation value where L02 names one, and are confirmed by main's
 * native `os.confirm` (L01 §3.6) before the handler acts; meta has no field for the native confirm,
 * so the handlers own it. `blobs.resolve` is a HostBridge message (host-bridge.ts), not a procedure.
 */

const NoInput = z.strictObject({});

// ---------------------------------------------------------------------------------------------
// Queries

/** L02 §3 `storage.stats`, §5.12. Errors: none. */
export const stats = oc.input(NoInput).output(StorageStatsSchema);

/** L02 §3 `storage.listBackups`, §5.7–§5.8 (newest first). Errors: none. */
export const listBackups = oc
  .input(NoInput)
  .output(z.object({ items: z.array(BackupSchema).max(BACKUP_LIST_MAX) }));

/**
 * L02 §3 `storage.lastImportReport`, §5.8, §5.10: `kernel_meta` `import.lastReport`; `null` when
 * there was no import or restore. Errors: none.
 */
export const lastImportReport = oc.input(NoInput).output(ImportReportSchema.nullable());

/** L26 §3 `app.storageStats` (computed by L02 from `storage.stats`). Errors: none. */
export const appStorageStats = oc.input(NoInput).output(AppStorageStatsSchema);

// ---------------------------------------------------------------------------------------------
// Backups and restore (L02 §5.8, §4.4)

/** L02 §3 `storage.backup` (kind `manual`). Errors: `storage.disk_full`. */
export const backup = oc.input(commandInput({})).output(commandResult(JobRefSchema));

/**
 * L02 §3 `storage.restore`, §4.4, §5.8: `{ ok: true }`, then the Core restarts. Errors:
 * `rpc.not_found` (unknown backup), `db.newer_than_app`, `db.corrupt`, `storage.disk_full`.
 */
export const restore = oc
  .input(commandInput({ backupId: BackupIdSchema, confirm: z.literal('restore') }))
  .output(commandResult(OkSchema));

/** L02 §3 `storage.deleteBackup` (any kind). Errors: `rpc.not_found`. */
export const deleteBackup = oc
  .input(commandInput({ id: BackupIdSchema }))
  .output(commandResult(z.object({ ok: z.literal(true), freedBytes: z.number().int().min(0) })));

// ---------------------------------------------------------------------------------------------
// Export and import (L02 §5.10)

/**
 * L02 §3 `storage.export`; `destination` is a grant minted from `os.pickSave` (L03 §5.8). Errors:
 * `storage.disk_full`, `storage.invalid_destination`, `path.grant_invalid`, `rpc.invalid_input` (a
 * plain path).
 */
export const exportData = oc
  .input(
    commandInput({
      destination: z.union([PathGrantSchema, z.strictObject({ pick: z.literal(true) })]),
      includeWorkspaceFiles: z.boolean().default(false),
    }),
  )
  .output(commandResult(JobRefSchema));

/**
 * L02 §3 `storage.inspectImport`: validates the archive (§5.10), writing nothing. Errors:
 * `export.invalid_archive`, `import.newer_than_app`, `import.schema_mismatch`,
 * `path.grant_invalid`, `rpc.invalid_input` (a plain path).
 */
export const inspectImport = oc
  .input(commandInput({ archive: PathGrantSchema }))
  .output(commandResult(InspectImportResultSchema));

/**
 * L02 §3 `storage.import` (replace everything), §4.4: `{ jobId }`, then the Core restarts. Errors:
 * `export.invalid_archive`, `import.newer_than_app`, `import.schema_mismatch`, `storage.disk_full`,
 * `path.grant_invalid` (an `archiveId` of another client or older than 30 min).
 */
export const importData = oc
  .input(commandInput({ archiveId: ArchiveIdSchema, confirm: z.literal('replace') }))
  .output(commandResult(JobRefSchema));

/**
 * L02 §3 `storage.importAgents` (add agents, §5.10): each chosen agent becomes an L10 import review.
 * Errors: `export.invalid_archive`, `import.newer_than_app`, `import.schema_mismatch`,
 * `storage.disk_full`, `path.grant_invalid`.
 */
export const importAgents = oc
  .input(
    commandInput({
      archiveId: ArchiveIdSchema,
      agentIds: z.array(AgentIdSchema).min(1).max(ARCHIVE_AGENTS_MAX),
      include: ImportAgentsIncludeSchema.default({
        memory: false,
        knowledgeFiles: false,
        conversations: false,
      }),
    }),
  )
  .output(commandResult(JobRefSchema));

// ---------------------------------------------------------------------------------------------
// Delete everything (L02 §5.11)

/** L02 §3 `storage.wipe`: returns after step 8, then the Core restarts. Errors: none. */
export const wipe = oc
  .input(
    commandInput({
      confirm: z.literal('delete-all'),
      alsoWorkspaceFiles: z.boolean().default(false),
    }),
  )
  .output(
    commandResult(z.object({ results: z.array(WipeStepResultSchema).max(WIPE_RESULTS_MAX) })),
  );

// ---------------------------------------------------------------------------------------------
// Maintenance (L02 §2.4, §5.9, §5.12)

/** L02 §3 `storage.checkIntegrity`, §5.9. Errors: none (a failure is the job's outcome). */
export const checkIntegrity = oc
  .input(commandInput({ full: z.boolean().default(false) }))
  .output(commandResult(JobRefSchema));

/** L02 §3 `storage.rebuildProjections`, §2.4. Errors: none. */
export const rebuildProjections = oc
  .input(
    commandInput({ which: z.array(ProjectionSchema).min(1).max(ProjectionSchema.options.length) }),
  )
  .output(commandResult(JobRefSchema));

/** L02 §3 `storage.recount` (L10 §5.7 categories); all agents when `agentId` is absent. Errors: none. */
export const recount = oc
  .input(commandInput({ agentId: AgentIdSchema.optional() }))
  .output(commandResult(JobRefSchema));

/** L02 §3 `storage.clearCache` (L10 §5.7); all agents when `agentId` is absent. Errors: none. */
export const clearCache = oc
  .input(commandInput({ agentId: AgentIdSchema.optional() }))
  .output(commandResult(z.object({ freedBytes: z.number().int().min(0) })));

// ---------------------------------------------------------------------------------------------
// jobs.watch (L02 §3, L01 §3.4)

/** `jobs.watch` cursor: the job row's revision, increasing with every snapshot. */
export const JobCursorSchema = z.number().int().min(0);

/** Frames of `jobs.watch`: `snapshot` frames of the job, then `end` once it is terminal. */
export const JobFrameSchema = snapshotStreamFrame(
  JobSnapshotSchema,
  JobCursorSchema,
  JobSnapshotSchema,
);

/** L02 §3 `jobs.watch`. Errors: `rpc.not_found`. */
export const watch = oc
  .input(z.strictObject({ jobId: JobIdSchema, streamId: StreamIdSchema.optional() }))
  .output(eventIterator(JobFrameSchema));

// ---------------------------------------------------------------------------------------------
// Router and metadata

export const storageContract = {
  storage: {
    stats,
    listBackups,
    backup,
    restore,
    deleteBackup,
    export: exportData,
    inspectImport,
    import: importData,
    importAgents,
    lastImportReport,
    wipe,
    checkIntegrity,
    rebuildProjections,
    recount,
    clearCache,
  },
  jobs: { watch },
  /** L26's `app` namespace; merge into it, do not replace it (L02 §3: "a view of" `storage.stats`). */
  app: { storageStats: appStorageStats },
};

const SINCE = '0.2';

/**
 * Access per L02 §3 (where the M1 breakdown's "all local-only" differs, the L-doc wins):
 * `storage.recount`, `storage.clearCache` and `jobs.watch` are `remote-allowed`. No procedure here
 * carries a secret value or a passphrase, so none is `sensitive` (L03 §3). `topics` is for queries
 * (L01 §3.2); none of these queries reads a change-feed collection (disk sizes, backup files and
 * `kernel_meta` are not published). `storage.recount` and `storage.clearCache` publish `agents` /
 * `agent:<id>` when a storage breakdown changes (L02 §3 "Topics"); the restore, import and wipe
 * commands change `data.epoch`, which makes every client drop its cache (L01 §5.4).
 *
 * `nativeConfirm` marks the commands whose handler waits for main's `os.confirm` (L02 §3: restore,
 * deleteBackup, export, import, wipe); they and `inspectImport` (a large archive is read and
 * hashed) get the user-wait timeout. Cleanup (`deleteBackup`, `clearCache`, `wipe`) still runs at
 * disk state `critical` (L02 §5.12).
 */
export const storageMeta = {
  'storage.stats': { kind: 'query', access: 'local-only', since: SINCE },
  'storage.listBackups': { kind: 'query', access: 'local-only', since: SINCE },
  'storage.backup': { kind: 'command', access: 'local-only', since: SINCE },
  'storage.restore': {
    kind: 'command',
    access: 'local-only',
    since: SINCE,
    nativeConfirm: true,
    timeoutMs: USER_WAIT_TIMEOUT_MS,
  },
  'storage.deleteBackup': {
    kind: 'command',
    access: 'local-only',
    since: SINCE,
    allowedAtCriticalDisk: true,
    nativeConfirm: true,
    timeoutMs: USER_WAIT_TIMEOUT_MS,
  },
  'storage.export': {
    kind: 'command',
    access: 'local-only',
    since: SINCE,
    nativeConfirm: true,
    timeoutMs: USER_WAIT_TIMEOUT_MS,
  },
  'storage.inspectImport': {
    kind: 'command',
    access: 'local-only',
    since: SINCE,
    timeoutMs: USER_WAIT_TIMEOUT_MS,
  },
  'storage.import': {
    kind: 'command',
    access: 'local-only',
    since: SINCE,
    nativeConfirm: true,
    timeoutMs: USER_WAIT_TIMEOUT_MS,
  },
  'storage.importAgents': { kind: 'command', access: 'local-only', since: SINCE },
  'storage.lastImportReport': { kind: 'query', access: 'local-only', since: SINCE },
  'storage.wipe': {
    kind: 'command',
    access: 'local-only',
    since: SINCE,
    allowedAtCriticalDisk: true,
    nativeConfirm: true,
    timeoutMs: USER_WAIT_TIMEOUT_MS,
  },
  'storage.checkIntegrity': { kind: 'command', access: 'local-only', since: SINCE },
  'storage.rebuildProjections': { kind: 'command', access: 'local-only', since: SINCE },
  'storage.recount': {
    kind: 'command',
    access: 'remote-allowed',
    scope: 'manage',
    since: SINCE,
  },
  'storage.clearCache': {
    kind: 'command',
    access: 'remote-allowed',
    scope: 'manage',
    since: SINCE,
    allowedAtCriticalDisk: true,
  },
  'jobs.watch': { kind: 'stream', access: 'remote-allowed', scope: 'read', since: SINCE },
  'app.storageStats': { kind: 'query', access: 'local-only', since: SINCE },
} as const satisfies Record<string, ProcedureMeta>;

export type StoragePath = keyof typeof storageMeta;
