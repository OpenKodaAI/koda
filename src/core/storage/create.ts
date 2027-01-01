import { mkdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { WipeStepResult } from '@koda/contracts/entities/storage';
import type { ChangeFeed, Db, EventStore, KernelMeta, Migration, ReaderPool } from '../db';
import { KodaError, type Clock, type IdGenerator, type Logger, type RandomSource } from '../kernel';
import { createAccounting, type AccountingPorts } from './accounting';
import { workspaceUsage } from './stats';
import { createBlobMaintenance } from './blob-gc';
import { createBlobStore } from './blob-store';
import { createBackups } from './backups';
import { createDiskGuard, createDiskMonitor } from './disk';
import { emitEvent } from './emit';
import { createArchiveRegistry, type ImportDeps } from './imports';
import { installAgentImport, type ImportAgents, type AgentImportTarget } from './import-agents';
import { createJobs } from './jobs';
import { createKeyedMutex } from './keyed-mutex';
import { storageLayout } from './layout';
import type {
  AgentAccounting,
  Blobs,
  CoreRestart,
  FaultPoint,
  ImportSanitizer,
  DeviceSeal,
  PrepareSeal,
  JobRunner,
  Jobs,
  PathGrants,
  ProjectionRebuilders,
  SecretsForStorage,
  StorageBridge,
  StorageService,
  StorageSettings,
  WipeOutcome,
  WipeParticipants,
  ReviewRestore,
} from './ports';
import { registerHandlers, type ContentMaintenance } from './handlers';
import { createReplacementGuard } from './replace-guard';
import { createRunTemp, type RunTemp } from './run-temp';
import { createJobRunner } from './runner';
import { keepRecurringChains, scheduleRecurring } from './schedule';
import { createKnownSchemas } from './schema-hash';
import { createStorageService } from './service';
import { createWholeFile } from './whole-file';
import { revokeAll, runWipe, truncateResults, wipeHosts, type WipeDeps } from './wipe';

export interface StorageDeps extends AccountingPorts {
  content?: ContentMaintenance;
  db: Db;
  feed: ChangeFeed;
  meta: KernelMeta;
  events: EventStore;
  clock: Clock;
  ids: IdGenerator;
  logger: Logger;
  random: RandomSource;
  /** 128 random bits, base64url (22 chars): `archiveId`s. */
  randomToken: () => string;
  dataDir: string;
  appVersion: string;
  migrations: readonly Migration[];
  freeDiskBytes: (dir: string) => number | undefined;
  bridge: StorageBridge;
  paths?: PathGrants | undefined;
  secrets?: SecretsForStorage | undefined;
  settings: StorageSettings;
  mcpRoot?: () => string;
  participants?: WipeParticipants;
  sanitizers?: readonly ImportSanitizer[];
  /** Temporary owners cleared on detached copies only, including exports. */
  temporary?: ImportSanitizer;
  prepareSeal?: PrepareSeal;
  /** What a same-machine restore brings back (L03 AC 39). Absent: every restore is foreign. */
  reviewRestore?: ReviewRestore;
  /** Which devices of a backup stay (L24 §5.13). Absent: a build without remote access. */
  devices?: DeviceSeal;
  projections?: ProjectionRebuilders;
  restart: CoreRestart;
  /** OS temp dir; default `os.tmpdir()` (L02 §5.1 run temp root). */
  osTmpDir?: string;
  /** The run temp root when the runner has one already. */
  runTemp?: RunTemp;
  fault?: FaultPoint;
  /** Without a pool, as in the tests of this module, the Core thread reads the whole file. */
  readers?: Pick<ReaderPool, 'read'> | undefined;
}

export interface Storage {
  service: StorageService;
  installAgentImport(target: AgentImportTarget): ImportAgents;
  accounting: AgentAccounting;
  /** The parts of the wipe for `app.prepareRemoval` (L29 §5.11), which has asked already. */
  removal: {
    revokeAll(): Promise<WipeOutcome>;
    /** Absent: nobody here can reach a host. */
    hosts: (() => Promise<WipeOutcome>) | undefined;
    wipe(revoked: WipeOutcome): Promise<WipeOutcome>;
  };
  jobs: Jobs;
  runner: JobRunner;
  blobs: Blobs;
  /** The interceptor's `DiskGuard` (`api/ports.ts`). */
  diskGuard: { state(): 'ok' | 'low' | 'critical' };
  /** Somebody met a damaged page: the file is checked now, at most once an hour (§5.9, R5656). */
  damaged(): void;
  /** Boot steps once the database is open and migrated (L02 §2.2, §5.1, §5.9, §5.11 step 8). */
  /** `safeMode` (L01 §5.3): no recurring maintenance is scheduled. */
  boot(args: {
    wiped?: readonly WipeStepResult[] | undefined;
    uncleanShutdown: boolean;
    safeMode?: boolean;
  }): void;
  /** `safeMode`: the runner drains only on manual commands (no poll timer). */
  start(options?: { safeMode?: boolean }): void;
  stop(): Promise<void>;
}

/** Builds the storage module (L02 M1): jobs, blobs, backups, export/import, wipe, stats. */
export function createStorage(deps: StorageDeps): Storage {
  const { db, clock, ids, logger, meta, events } = deps;
  const layout = storageLayout(deps.dataDir);
  const guard = createReplacementGuard(layout);
  const mutex = createKeyedMutex();
  const disk = createDiskMonitor({ dataDir: deps.dataDir, freeDiskBytes: deps.freeDiskBytes });
  const jobs = createJobs({ db, clock, ids, random: deps.random });
  const runner = createJobRunner({ jobs, clock, logger });
  const blobs = createBlobStore({
    db,
    clock,
    ids,
    layout,
    mutex,
    disk,
    ...opt('fault', deps.fault),
  });
  const stopping = new AbortController();
  const wholeFile = createWholeFile(db, deps.readers, stopping.signal);
  const backups = createBackups({
    db,
    wholeFile,
    clock,
    layout,
    disk,
    meta,
    events,
    keepDaily: () => deps.settings.backupKeep(),
  });
  const maint = createBlobMaintenance({
    db,
    clock,
    logger,
    layout,
    mutex,
    backups,
    verify: blobs.verify,
    ...opt('fault', deps.fault),
  });
  const schemas = createKnownSchemas(deps.migrations, clock);
  const registry = createArchiveRegistry({ clock, randomToken: deps.randomToken });
  const instanceId = () => {
    const id = meta.get('instance.id');
    if (typeof id !== 'string') throw new KodaError('core.internal', { detail: 'no instance.id' });
    return id;
  };
  const workspaceFolder = () => deps.settings.workspaceFolder();
  let workspaceAgents = '';
  const loadWorkspace = () =>
    void workspaceFolder().then(
      (folder) => (workspaceAgents = join(folder, 'agents')),
      () => undefined,
    );
  function workspaceAgentsDirSync() {
    if (!deps.settings.workspaceFolderSync) return workspaceAgents;
    const folder = deps.settings.workspaceFolderSync();
    if (folder) return join(folder, 'agents');
    loadWorkspace();
    return '';
  }
  function outputDirs() {
    const { agentFolders } = deps;
    if (!agentFolders) return [];
    const owners = db.conn
      .prepare("select id from agents where state<>'deleting'")
      .pluck()
      .all() as string[];
    return owners.map((id) => agentFolders(id).outputDir);
  }
  const usage = createAccounting({
    ...deps,
    layout,
    disk,
    jobs,
    runner,
    workspaceLimit: () => deps.settings.workspaceLimitBytes?.() ?? null,
    workspaceBytes() {
      const root = workspaceAgentsDirSync();
      if (!root) throw new KodaError('db.busy');
      return workspaceUsage(layout, [root, ...outputDirs()]).workspaceBytes;
    },
  });
  const { accounting } = usage;
  const stopStorage = async () => {
    stopping.abort();
    await Promise.all([runner.stop(), usage.stop()]);
  };
  const importDeps: ImportDeps = {
    clock,
    ids,
    layout,
    disk,
    backups,
    blobs,
    sanitizers: (branch) => [
      ...(deps.temporary ? [deps.temporary] : []),
      ...(branch === 'foreign' ? (deps.sanitizers ?? []) : []),
    ],
    ...opt('prepareSeal', deps.prepareSeal),
    instanceId,
    workspaceFolder,
    restart: deps.restart,
    stopping: stopping.signal,
    guard,
    ...opt('fault', deps.fault),
  };
  const exportGrants = new Set<string>();
  const runTemp =
    deps.runTemp ??
    createRunTemp({
      ...{ temp: deps.osTmpDir ?? tmpdir(), dataDir: deps.dataDir },
      ...{ instanceId, clock },
    });

  let nextCheck = 0;
  const checkSoon = () => {
    jobs.enqueue({
      kind: 'storage.checkIntegrity',
      payload: { full: false },
      dedupKey: 'quick_check',
    });
    runner.poke();
  };
  registerHandlers({
    wholeFile,
    stopped: stopping.signal,
    random: deps.random,
    content: deps.content,
    runTemp,
    logs: layout.logs,
    runner,
    jobs,
    db,
    feed: deps.feed,
    clock,
    logger,
    events,
    backups,
    maint,
    disk,
    registry,
    importDeps,
    settings: deps.settings,
    projections: { ...deps.projections, 'agent-storage': accounting.rebuild },
    exportGrants,
    exportDeps: {
      ...opt('temporary', deps.temporary),
      wholeFile,
      clock,
      ids,
      layout,
      appVersion: deps.appVersion,
      schemaHead: () => schemas.current(),
      extraExcludedTables: () => deps.secrets?.exportExcludedTables() ?? [],
      workspaceFolder,
      blobs,
    },
  });

  keepRecurringChains(jobs, clock);

  const wipeDeps: WipeDeps = {
    clock,
    logger,
    layout,
    bridge: deps.bridge,
    ...opt('mcpRoot', deps.mcpRoot),
    participants: deps.participants ?? {},
    vault: deps.secrets,
    workspaceFolder,
    runTemp,
    stopStorage,
    guard,
    ...opt('fault', deps.fault),
    restart: deps.restart,
    instanceId() {
      const id = deps.meta.get('instance.id');
      return typeof id === 'string' ? id : undefined;
    },
  };
  const service = createStorageService({
    layout,
    db,
    feed: deps.feed,
    meta,
    jobs,
    poke: () => runner.poke(),
    disk,
    backups,
    registry,
    schemas,
    bridge: deps.bridge,
    paths: deps.paths,
    devices: deps.devices,
    reviewRestore: deps.reviewRestore,
    importDeps,
    wipeDeps,
    exportGrants,
    workspaceAgentsDirSync,
    outputDirs,
    accounting,
  });

  return {
    service,
    installAgentImport: (target) =>
      installAgentImport({ registry, ids, disk, layout, schemas, jobs, runner }, target),
    accounting,
    removal: {
      revokeAll: () => revokeAll(wipeDeps),
      hosts: wipeDeps.participants.hostsWipeRemoteData && (() => wipeHosts(wipeDeps)),
      wipe: (revoked) => runWipe(wipeDeps, { alsoWorkspaceFiles: false, revoked }),
    },
    jobs,
    runner,
    blobs,
    diskGuard: createDiskGuard(disk, clock),
    damaged() {
      if (clock.now() < nextCheck) return;
      nextCheck = clock.now() + 3_600_000;
      logger.warn('storage.damaged_page');
      try {
        checkSoon();
      } catch (error) {
        // A file that is badly broken takes no job any more.
        logger.error('storage.check_failed', { error });
      }
    },
    boot({ wiped, uncleanShutdown, safeMode = false }) {
      for (const dir of [layout.blobsSha, layout.daily, layout.manual, layout.cache]) {
        mkdirSync(dir, { recursive: true, mode: 0o700 });
      }
      maint.sweepAtBoot();
      runTemp.root();
      db.write((tx) => {
        if (meta.get('data.epoch') === undefined) meta.set(tx, 'data.epoch', ids.ulid());
        if (wiped) {
          emitEvent(
            events,
            tx,
            'storage.wiped',
            { results: truncateResults(wiped) },
            'local-desktop',
          );
        }
      });
      jobs.recoverLeased();
      if (!safeMode) scheduleRecurring(jobs, clock);
      usage.boot(safeMode);
      if (uncleanShutdown) {
        checkSoon();
      }
      loadWorkspace();
    },
    start: (options = {}) => runner.start({ poll: !(options.safeMode ?? false) }),
    stop: stopStorage,
  };
}

/** `{ [key]: value }` when defined, `{}` otherwise (exactOptionalPropertyTypes). */
function opt<K extends string, V>(key: K, value: V | undefined): { [P in K]?: V } {
  return value === undefined ? {} : ({ [key]: value } as { [P in K]?: V });
}
