import * as z from 'zod';
import { idSchema } from '../schemas/ids';
import { KodaErrorSchema } from '../schemas/error';
import { KeyTextSchema } from '../text';
import { AgentIdSchema, IntegrationIdSchema } from './agent-parts';

/** Re-exported for `rpc/storage.ts` (one definition, in `agent-parts.ts`). */
export { AgentIdSchema };

/**
 * Storage entities (L02 §3, §5.8, §5.10–§5.12) as the M1 contract returns them. Times on the wire
 * are ISO strings; sizes are integer bytes. Fields whose data arrives in a later milestone are
 * nullable (`null` = not measured yet), never a made-up number (AGENTS.md rule 12).
 */

const IsoTime = z.iso.datetime();
const Bytes = z.number().int().min(0);
const Count = z.number().int().min(0);
const Version = z.string().min(1).max(64);
const MessageKey = z.string().min(1).max(200);

export const JobIdSchema = idSchema('job');

/**
 * A blob id: `blb_<sha256 hex>` (L02 §2.2 `blobs`), content-addressed, not a ULID, so it has its
 * own schema instead of `idSchema('blb')`.
 */
export const BlobIdSchema = z.string().regex(/^blb_[0-9a-f]{64}$/);
export function blobUrl(id: string, variant?: 'display-image' | 'thumbnail') {
  return 'koda-blob://' + id + (variant ? '?derivative=' + variant : '');
}

/** A migration id, `YYYYMMDDHHmmss_<module>_<slug>` (L02 §2.2 `schema_migrations`). */
export const SchemaHeadSchema = z
  .string()
  .max(128)
  .regex(/^\d{14}_[a-z0-9]+_[a-z0-9_-]+$/);

// ---------------------------------------------------------------------------------------------
// Disk usage (L02 §3 `storage.stats`, §5.12; L26 `app.storageStats`)

/** L02 §5.12: ok ≥ 2 GiB free, low < 2 GiB, full < 500 MiB, critical < 100 MiB. */
export const DiskStateSchema = z.enum(['ok', 'low', 'full', 'critical']);

export const StorageStatsSchema = z.object({
  dataDir: z.string().min(1).max(4_096),
  dbBytes: Bytes,
  walBytes: Bytes,
  blobsBytes: Bytes,
  blobCount: Count,
  backupsBytes: Bytes,
  logsBytes: Bytes,
  cacheBytes: Bytes,
  browserProfilesBytes: Bytes,
  /** The MCP root (L15); measured from M5 (L02 §11), `null` until then. */
  mcpBytes: Bytes.nullable(),
  /** Managed runtimes under `<MCP root>/runtime/` (L15 §5.17); M5, `null` until then. */
  runtimeBytes: Bytes.nullable(),
  workspaceBytes: Bytes,
  /** `null` when the volume cannot be measured. */
  freeDiskBytes: Bytes.nullable(),
  diskState: DiskStateSchema,
});

/** L26 §3 `app.storageStats`: a view of `storage.stats` for Settings → Privacy & data. */
export const AppStorageStatsSchema = z.object({
  dataDir: z.string().min(1).max(4_096),
  totalBytes: Bytes,
  dbBytes: Bytes,
  blobBytes: Bytes,
  browserProfilesBytes: Bytes,
});

// ---------------------------------------------------------------------------------------------
// Backups (L02 §5.7, §5.8)

/**
 * The kinds of `storage.listBackups`. L02 §3's output lists four, but `storage.deleteBackup` acts on
 * "any kind, including `pre-restore`, `pre-import` and `rolled-back` copies" (§3, §5.7), so the list
 * shows them too; same set as the `storage.backup_*` event payloads (events.ts).
 */
export const BackupKindSchema = z.enum([
  'pre-migrate',
  'pre-update',
  'daily',
  'manual',
  'pre-restore',
  'pre-import',
  'rolled-back',
]);

/**
 * Opaque backup id minted by the Core from the file it names; never a path (no `/`, `\` or `..`), so
 * a caller cannot point `storage.restore` or `storage.deleteBackup` outside `backups/`.
 */
export const BackupIdSchema = z
  .string()
  .regex(/^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/)
  .refine((id) => !id.includes('..'), 'invalid backup id');

export const BackupSchema = z.object({
  id: BackupIdSchema,
  kind: BackupKindSchema,
  bytes: Bytes,
  schemaHead: SchemaHeadSchema,
  appVersion: Version,
  createdAt: IsoTime,
});

/** At most 3 pre-migrate + 1 pre-update + 30 daily, plus manual copies kept until deleted. */
export const BACKUP_LIST_MAX = 1_000;

// ---------------------------------------------------------------------------------------------
// Path grants and archives (L03 §5.8, L02 §5.10)

/** Path grants moved to `schemas/path-grant.ts` (L03 §5.8); re-exported for existing imports. */
export { PathGrantSchema } from '../schemas/path-grant';

/** Returned by `storage.inspectImport`: bound to the calling client, valid 30 min (L02 §3). */
export const ArchiveIdSchema = z.string().regex(/^[A-Za-z0-9_-]{22}$/);

/** §5.10 entry names: relative, no `..`, no backslash, ≤ 512 bytes (the Core checks bytes and NFC). */
export const ArchiveEntryPathSchema = z.string().min(1).max(512);

export const ArchiveEntrySchema = z.object({
  path: ArchiveEntryPathSchema,
  sha256: z.string().regex(/^[0-9a-f]{64}$/),
  bytes: Bytes,
});

/** §5.10: at most 1 000 000 entries per archive. */
export const ARCHIVE_MAX_ENTRIES = 1_000_000;

/** Row counts per table in the archive (`manifest.counts`). */
export const ArchiveCountsSchema = z.record(z.string().min(1).max(64), Count);

/** `manifest.json` of a `.koda.zip` (L02 §5.10), as read from the archive. */
export const ArchiveManifestSchema = z.object({
  format: z.literal(1),
  appVersion: Version,
  contractVersion: Version,
  schemaHead: SchemaHeadSchema,
  createdAt: IsoTime,
  counts: ArchiveCountsSchema,
  entries: z.array(ArchiveEntrySchema).max(ARCHIVE_MAX_ENTRIES),
});

/**
 * The `manifest` returned by `storage.inspectImport`: the file's manifest without its `entries`
 * list (up to a million rows), which stays in the Core; `entryCount` and `totalBytes` summarise it.
 */
export const ArchiveManifestSummarySchema = ArchiveManifestSchema.omit({ entries: true }).extend({
  entryCount: Count,
  totalBytes: Bytes,
});

/** An agent found in the archive, for the "Add agents" checklist (L02 §5.10). */
export const ArchiveAgentSchema = z.object({
  id: AgentIdSchema,
  /** The agent's name as stored in the archive (L10: 1–32 chars); shown as is. */
  name: z.string().min(1).max(32),
  sessions: Count,
});

export const ARCHIVE_AGENTS_MAX = 1_000;

export const InspectImportResultSchema = z.object({
  archiveId: ArchiveIdSchema,
  manifest: ArchiveManifestSummarySchema,
  /** Non-blocking findings (older schema head that will migrate, …) as message keys. */
  warnings: z.array(KeyTextSchema).max(100),
  agents: z.array(ArchiveAgentSchema).max(ARCHIVE_AGENTS_MAX),
});

/** What `storage.importAgents` brings for each chosen agent (L02 §3, §5.10). */
export const ImportAgentsIncludeSchema = z.strictObject({
  memory: z.boolean().default(false),
  knowledgeFiles: z.boolean().default(false),
  conversations: z.boolean().default(false),
});

// ---------------------------------------------------------------------------------------------
// Import report (L02 §3 `storage.lastImportReport`, §5.8, §5.10; `kernel_meta` `import.lastReport`)

export const ImportReportItemSchema = z.object({
  /** What was reset: a covered-row kind or table (`trusted_folder`, `mcp_server`, `automation`…). */
  kind: z.string().min(1).max(64),
  /** The row's id, or the settings key for a `settings` row. */
  id: z.string().min(1).max(256),
  labelKey: MessageKey,
});

/** A provider connection with a custom `base_url` kept from the archive (storage-secrets #24). */
export const ImportReportEndpointSchema = z.object({
  connectionId: idSchema('prv'),
  baseUrl: z.string().min(1).max(2_048),
});

export const ImportReportSchema = z.object({
  source: z.enum(['import', 'restore']),
  importedAt: IsoTime,
  disabled: z.array(ImportReportItemSchema).max(10_000),
  endpoints: z.array(ImportReportEndpointSchema).max(1_000),
  devicesRevoked: Count,
});

// ---------------------------------------------------------------------------------------------
// Delete everything (L02 §5.11)

/** One target of a wipe step; `errorKey` set when `ok` is false. Same shape as `storage.wiped`. */
export const WipeStepResultSchema = z.object({
  step: z.string().min(1).max(64),
  target: z.string().max(256),
  ok: z.boolean(),
  errorKey: MessageKey.optional(),
  integrationId: IntegrationIdSchema.optional(),
  revokeUrl: z
    .url({ protocol: /^https$/, hostname: z.regexes.domain })
    .max(2048)
    .refine((raw) => {
      const url = new URL(raw);
      return !url.username && !url.password && !url.port && !/[?#]/.test(raw);
    })
    .optional(),
});

/** Results of one wipe: one row per hook, grant, device, host and path group (§5.11). */
export const WIPE_RESULTS_MAX = 256;

// ---------------------------------------------------------------------------------------------
// Maintenance (L02 §2.4, §5.9)

/** `storage.rebuildProjections { which }` (L02 §2.4, §3): each name has an owner that answers. */
export const ProjectionSchema = z.enum([
  'fts',
  'vectors',
  'messages',
  'inbox',
  'usage',
  'development',
  'agent-storage',
]);

// ---------------------------------------------------------------------------------------------
// Jobs (L02 §2.2 `jobs`, §3 `jobs.watch`)

/** `jobs.status` (L02 §2.2). `done`, `failed`, `dead` and `cancelled` are terminal. */
export const JobStatusSchema = z.enum(['queued', 'leased', 'done', 'failed', 'dead', 'cancelled']);

export const JOB_TERMINAL_STATUSES = ['done', 'failed', 'dead', 'cancelled'] as const;

/** `jobs.progress` (L02 §2.2): `phase` is a short machine name the client maps to a label. */
export const JobProgressSchema = z.object({
  done: Count,
  total: Count.nullable(),
  phase: z.string().min(1).max(64),
});

/** What `jobs.watch` snapshots carry (L02 §3): `error` is the job's `last_error`. */
export const JobSnapshotSchema = z.object({
  status: JobStatusSchema,
  progress: JobProgressSchema.nullable(),
  error: KodaErrorSchema.optional(),
});

/** `{ jobId }`, the value of every command that queues a job. */
export const JobRefSchema = z.object({ jobId: JobIdSchema });

export type DiskState = z.infer<typeof DiskStateSchema>;
export type StorageStats = z.infer<typeof StorageStatsSchema>;
export type AppStorageStats = z.infer<typeof AppStorageStatsSchema>;
export type BackupKind = z.infer<typeof BackupKindSchema>;
export type Backup = z.infer<typeof BackupSchema>;
export type ArchiveManifest = z.infer<typeof ArchiveManifestSchema>;
export type ArchiveManifestSummary = z.infer<typeof ArchiveManifestSummarySchema>;
export type ArchiveAgent = z.infer<typeof ArchiveAgentSchema>;
export type InspectImportResult = z.infer<typeof InspectImportResultSchema>;
export type ImportReport = z.infer<typeof ImportReportSchema>;
export type WipeStepResult = z.infer<typeof WipeStepResultSchema>;
export type Projection = z.infer<typeof ProjectionSchema>;
export type JobStatus = z.infer<typeof JobStatusSchema>;
export type JobProgress = z.infer<typeof JobProgressSchema>;
export type JobSnapshot = z.infer<typeof JobSnapshotSchema>;
