import type { Readable } from 'node:stream';
import type { BridgeParams, BridgeResult } from '@koda/contracts/host-bridge';
import type {
  AppStorageStats,
  Backup,
  DiskState,
  ImportReport,
  InspectImportResult,
  Projection,
  StorageStats,
  JobProgress,
  JobSnapshot,
  JobStatus,
  WipeStepResult,
} from '@koda/contracts/entities/storage';
import type { KodaError } from '../kernel';
import type { JsonValue, WriteTx } from '../db';

/**
 * Ports of the storage module (L02 M1): what it offers (`Jobs`, `Blobs`, `Backups`, the disk
 * guard) and the narrow interfaces it consumes from other modules, each with a fake in tests.
 */

// ---------------------------------------------------------------------------------------------
// Offered: jobs (L02 §2.2 `jobs`)

export interface JobRow {
  id: string;
  kind: string;
  payload: Record<string, JsonValue>;
  status: JobStatus;
  priority: number;
  runAt: number;
  attempts: number;
  maxAttempts: number;
  progress: JobProgress | null;
  dedupKey: string | null;
  portable: boolean;
  lastError: NonNullable<JobSnapshot['error']> | null;
  createdAt: number;
  updatedAt: number;
  finishedAt: number | null;
}

export interface EnqueueInput {
  kind: string;
  payload?: Record<string, JsonValue>;
  /** Not before; default now. */
  runAt?: number;
  priority?: number;
  maxAttempts?: number;
  /** At most one non-terminal job per key; a second enqueue returns the first. */
  dedupKey?: string;
  /** Kept in exports and by the sealing step (L02 §4.4 step 3). Default false. */
  portable?: boolean;
}

/** The durable queue (L02 §2.2, §5.7). Writes take their own transaction unless given one. */
export interface Jobs {
  enqueue(input: EnqueueInput, tx?: WriteTx): { id: string; deduped: boolean };
  get(id: string): JobRow | undefined;
  snapshot(id: string): JobSnapshot | undefined;
  /** Takes the due job with the highest priority (`queued` → `leased`). */
  leaseNext(heldKinds?: readonly string[]): JobRow | undefined;
  setProgress(id: string, progress: JobProgress): void;
  complete(id: string): void;
  /** Retryable errors back off (`min(2^attempts s, 1 h) ± 20 %`) until `max_attempts` → `dead`. */
  fail(id: string, error: KodaError): void;
  cancel(id: string): void;
  /**
   * Boot: every `leased` row returns to `queued` with `attempts + 1`, or `dead` once that reaches
   * `max_attempts` (L02 §2.2, AC 25).
   */
  recoverLeased(): number;
  /** Retention (§5.7): done/cancelled after 7 days, failed/dead after 30. */
  prune(): number;
  /** Called after every committed change of a job, with its id. */
  onChange(listener: (id: string) => void): () => void;
}

export interface JobContext {
  setProgress(progress: JobProgress): void;
}

export type JobHandler = (job: JobRow, ctx: JobContext) => Promise<void> | void;

/** Runs due jobs one at a time on the Core thread (no read workers in M1). */
export interface JobRunner {
  /** Readiness is checked outside the lease transaction. A held kind spends no attempts. */
  register(kind: string, handler: JobHandler, ready?: () => boolean): void;
  /** Runs every due job now; resolves with the number run. */
  drain(): Promise<number>;
  /** Wakes the runner soon (after an enqueue). */
  poke(): void;
  /**
   * Starts draining. `poll: false` (safe mode, L01 §5.3) runs jobs only when poked by a manual
   * command: no timer stays armed between drains.
   */
  start(options?: { poll?: boolean }): void;
  /** Takes no new job; resolves once the job in flight, if any, has returned (L02 §5.11 step 1). */
  stop(): Promise<void>;
}

// ---------------------------------------------------------------------------------------------
// Offered: blobs (L02 §5.6)

/** L02 §2.2 registered `blob_refs.owner_kind` values. */
export const BLOB_OWNER_KINDS = [
  'upload',
  'attachment',
  'derivative',
  'artifact_version',
  'artifact_download',
  'knowledge_item',
  'mcp_lock',
  'mcp_app',
  'template_skill',
  'audio_block',
  'image_block',
  'skill_file',
  'tool_result',
  'link_preview',
  'file_preimage',
  'session_event',
  'compaction_summary',
  'turn_context',
  'avatar',
  'terminal_scrollback',
  'automation_payload',
  'computer_frame',
  'export',
  // What a run on a host carries (L24b §5.25): the files of its message, its bundle, its history.
  'host_run',
  // On a host: the content of an install and every file that it names (L24b §5.33.4).
  'link_install',
] as const;
export type BlobOwnerKind = (typeof BLOB_OWNER_KINDS)[number];

export interface BlobOwner {
  kind: BlobOwnerKind;
  id: string;
}

export interface BlobInfo {
  id: string;
  sizeBytes: number;
  mime: string;
  status: 'ok' | 'corrupt' | 'missing';
  zeroRefSince: number | null;
  refs: number;
}

export interface Blobs {
  /** Writes bytes (§5.6 write path) and adds `owner`'s ref in one transaction. */
  put(
    source: Readable | Uint8Array,
    owner: BlobOwner,
    options?: {
      mime?: string;
      maxBytes?: number;
      expectedId?: string;
      /** Synchronous owner commit after insertRef. A throw rolls back both rows. */
      bind?: (tx: WriteTx, blobId: string, sizeBytes: number) => void;
    },
  ): Promise<{ id: string; sizeBytes: number }>;
  /** Writes a file only (import, §4.4 `preparing`); fails when its hash is not `expectedId`. */
  putFile(source: Readable, expectedId: string): Promise<void>;
  addRef(tx: WriteTx, blobId: string, owner: BlobOwner): void;
  removeRef(tx: WriteTx, blobId: string, owner: BlobOwner): void;
  /** For L14's retention limits only. Await dropPrunedVersion after committing the owner. */
  pruneVersion(tx: WriteTx, blobId: string, ownerId: string): void;
  dropPrunedVersion(blobId: string): Promise<void>;
  info(id: string): BlobInfo | undefined;
  /** HostBridge `blobs.resolve` (§3, §5.6): only an `ok`, referenced blob with its file. */
  resolve(id: string): { path: string; mime: string; size: number } | undefined;
  pathOf(id: string): string;
  /** Re-hashes the file: `corrupt` on mismatch, `missing` when absent. */
  verify(id: string): Promise<'ok' | 'corrupt' | 'missing'>;
}

// ---------------------------------------------------------------------------------------------
// Offered: disk state (L02 §5.12) and the RPC disk guard

export interface DiskMonitor {
  freeBytes(): number | undefined;
  state(): DiskState;
  /** Fails `storage.disk_full` at `full` or `critical` (new blobs, backups, exports, imports). */
  assertWritable(): void;
}

// ---------------------------------------------------------------------------------------------
// Consumed

/** The HostBridge calls this module makes (L01 §3.6). */
export interface StorageBridge {
  call<
    M extends
      | 'os.confirm'
      | 'os.pickSave'
      | 'loginItem.remove'
      | 'power.cancelAllWakes'
      | 'vault.anchorDelete',
  >(
    method: M,
    params: BridgeParams<M>,
  ): Promise<BridgeResult<M>>;
}

/** L03 §5.8 path grants (P2). `redeem` fails `path.grant_invalid` on an unknown/reused token. */
export interface PathGrants {
  grant?(targets: readonly { path: string; kind: 'file' }[], clientId: string): string[];
  redeem(token: string, clientId: string): { path: string; kind: 'file' | 'directory' };
}

/**
 * What storage needs from the secrets module (P2, L03): on "delete everything" the vault forgets
 * its in-memory key and caches (L02 §5.11 step 7); exports also empty the tables it names (on top
 * of L02 §5.10's list, which already holds `secrets`, `vault_keys` and `secure_forms`).
 */
export interface SecretsForStorage {
  forget(): Promise<void> | void;
  exportExcludedTables(): readonly string[];
}

/**
 * `import.sanitize` participants (L02 §5.10, L03 `COVERED_ROWS`). Empty in M1; each owner adds
 * one at its milestone. Runs inside the sanitizing transaction of `koda.db.next`.
 */
export interface ImportSanitizer {
  name: string;
  /** Only for the archive of an import: a backup of this computer keeps what this step resets. */
  importOnly?: true;
  sanitize(conn: WriteTx['conn']): readonly ImportReport['disabled'][number][];
  /**
   * Endpoints the report names before a key is typed (L02 AC 41: every imported provider
   * connection with a `base_url`). Read after `sanitize`, in the same transaction.
   */
  endpoints?(conn: WriteTx['conn']): readonly ImportReport['endpoints'][number][];
}

/** Something that a backup allows and the current database does not (L03 §5.14, AC 39). */
export interface RestoredGrant {
  group: 'rules' | 'folders' | 'other';
  /** A name to show: a tool, a folder, the key of a setting. */
  label: string;
  /** Names the row and its values, so that what was confirmed is what comes back. */
  id: string;
}

/**
 * The same-machine branch of a restore: undefined when the backup or the current database cannot
 * be verified here, which makes the restore a foreign one.
 */
export type ReviewRestore = (backup: WriteTx['conn']) => readonly RestoredGrant[] | undefined;

/** Reserved before sealing. No bridge call runs inside the staging transaction (L03 §5.14). */
export interface PreparedSeal extends ImportSanitizer {
  /** The last step of the transaction: it signs what the other steps left. */
  sign?(conn: WriteTx['conn']): void;
  stageAnchor(): Promise<void>;
  finish(committed: boolean): void;
}

/** `confirmed`: what the person allowed in the same-machine branch. Absent: the foreign one. */
export type PrepareSeal = (
  instanceId: string,
  confirmed?: readonly RestoredGrant[],
) => Promise<PreparedSeal>;

/**
 * What a restore does with the devices of the backup (L02 §4.4 step 7; L24 §5.13 owns the rule).
 * `current` is the database that is replaced, or null when it cannot be read.
 */
export interface DeviceSeal {
  countRestore(current: WriteTx['conn'] | null, next: WriteTx['conn']): number;
  /** In the transaction that seals `next`. */
  sealRestore(
    current: WriteTx['conn'] | null,
    next: WriteTx['conn'],
    deps: { now: number; eventId(): string },
  ): { revoked: number };
}

/** One wipe participant's outcome rows (L02 §5.11 steps 2–4, 6). */
export type WipeOutcome = readonly WipeStepResult[];

/**
 * Wipe participants of later milestones (L02 §5.11), each optional: L18 events, L15 MCP, L16
 * integrations, L24 remote devices, L24b hosts, L06 runs, L20 worktrees.
 */
export interface WipeParticipants {
  stopWork?(): Promise<void> | void;
  removeVendorHooks?(): Promise<WipeOutcome>;
  mcpRevokeAll?(): Promise<WipeOutcome>;
  integrationsRevokeAll?(): Promise<WipeOutcome>;
  devicesRevokeAll?(): Promise<WipeOutcome>;
  hostsWipeRemoteData?(): Promise<WipeOutcome>;
  removeWorktrees?(): Promise<WipeOutcome>;
}

/** Projection owners (L02 §2.4) answering `storage.rebuildProjections`. */
export type ProjectionRebuilders = Partial<Record<Projection, () => Promise<void> | void>>;

/** Asks the host to restart the Core (L02 §4.4 "Core restarts", §5.11). P1 owns the mechanics. */
export interface CoreRestart {
  request(reason: 'restore' | 'import' | 'wipe'): void;
}

/**
 * Crash injection (L02 AC 9, 20, 21): called at named points; a test throws to simulate a crash
 * there, or awaits to interleave two operations. Production passes none.
 */
export type FaultPoint = (point: string) => void | Promise<void>;

/** Settings this module reads (L26 registry keys `backup.*`, `workspaceFolder`). */
export interface StorageSettings {
  backupAuto(): boolean;
  backupKeep(): number;
  workspaceFolder(): Promise<string>;
  workspaceFolderSync?(): string | undefined;
  workspaceLimitBytes?(): number | null;
}

// ---------------------------------------------------------------------------------------------
// Offered: the facade the RPC routes call (`api/routes/storage.ts`)

export type StorageJobFrame =
  { type: 'snapshot'; value: JobSnapshot; cursor: number } | { type: 'end'; reason: 'completed' };

export interface StorageService {
  stats(): StorageStats;
  appStorageStats(): AppStorageStats;
  listBackups(): { items: Backup[] };
  lastImportReport(): ImportReport | null;
  backup(): { jobId: string };
  /** Native confirm, then the §4.4 replacement; the Core restarts. */
  restore(backupId: string): Promise<{ ok: true }>;
  deleteBackup(id: string): Promise<{ ok: true; freedBytes: number }>;
  exportData(args: {
    destination: string | { pick: true };
    includeWorkspaceFiles: boolean;
    clientId: string;
  }): Promise<{ jobId: string }>;
  inspectImport(args: { archive: string; clientId: string }): Promise<InspectImportResult>;
  importData(args: { archiveId: string; clientId: string }): Promise<{ jobId: string }>;
  wipe(args: { alsoWorkspaceFiles: boolean }): Promise<{ results: WipeStepResult[] }>;
  checkIntegrity(full: boolean): { jobId: string };
  rebuildProjections(which: readonly Projection[]): { jobId: string };
  recount(agentId?: string): { jobId: string };
  clearCache(agentId: string | undefined): { freedBytes: number };
  watchJob(jobId: string, signal: AbortSignal | undefined): AsyncGenerator<StorageJobFrame>;
  /** The feed head, for commands that publish nothing (`CommandResult.changeSeq`). */
  changeSeq(): number;
}
export type * from './agent-usage-ports';
