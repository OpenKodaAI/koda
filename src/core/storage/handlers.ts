import type { ChangeFeed, Db, EventStore } from '../db';
import {
  KodaError,
  asKodaError,
  toIso,
  type Clock,
  type Logger,
  type RandomSource,
} from '../kernel';
import type { BlobMaintenance } from './blob-gc';
import type { Backups } from './backups';
import { DISK_RECOVERED, diskStateOf } from './disk';
import { emitEvent } from './emit';
import { runExport, type ExportDeps } from './export';
import { runImport, type ArchiveRegistry, type ImportDeps } from './imports';
import type { Projection } from '@koda/contracts/entities/storage';
import { pruneLogs } from './log-files';
import { pruneFeed, pruneKernelTables } from './maintenance';
import { integrityRead, type IntegrityCheck } from './reads';
import type { WholeFile } from './whole-file';
import type {
  DiskMonitor,
  JobRow,
  JobRunner,
  Jobs,
  ProjectionRebuilders,
  StorageSettings,
} from './ports';
import { RUN_TEMP_MS, type RunTemp } from './run-temp';
import { scheduleNext, type RecurringKind } from './schedule';

const DAY = 86_400_000;

/** The search index and the vectors read what the others write, so they come last. */
const REBUILD_ORDER: readonly Projection[] = [
  'messages',
  'inbox',
  'usage',
  'development',
  'agent-storage',
  'fts',
  'vectors',
];

export interface ContentMaintenance {
  retain(): Promise<void>;
  /** Ends early when `stopped` says so. */
  reconcile(stopped: AbortSignal): Promise<void>;
}

export interface HandlerDeps {
  content?: ContentMaintenance | undefined;
  runTemp: Pick<RunTemp, 'sweep'>;
  /** The folder of the Core's own logs. */
  logs: string;
  runner: JobRunner;
  jobs: Jobs;
  db: Db;
  feed: ChangeFeed;
  clock: Clock;
  logger: Logger;
  events: EventStore;
  backups: Backups;
  maint: BlobMaintenance;
  disk: Pick<DiskMonitor, 'freeBytes'>;
  registry: ArchiveRegistry;
  importDeps: ImportDeps;
  exportDeps: ExportDeps;
  settings: StorageSettings;
  projections: ProjectionRebuilders;
  /**
   * Ids of the `storage.export` jobs this process enqueued from a redeemed path grant. A row from
   * anywhere else (an archive, a backup, an earlier process) never writes a file (review M1 #4).
   */
  exportGrants: Set<string>;
  wholeFile: WholeFile;
  /** The storage stops. */
  stopped: AbortSignal;
  random: RandomSource;
}

/** Work that reads the whole file would slow the start down, so it waits this long (R5517, R5687). */
export const WHOLE_FILE_AFTER_START_MS = 2 * 60_000;

const str = (job: JobRow, key: string) => {
  const value = job.payload[key];
  if (typeof value !== 'string') throw new KodaError('core.internal', { detail: `job ${key}` });
  return value;
};

/** Registers the storage job kinds with the runner (L02 §2.2 `jobs.kind`). */
export function registerHandlers(deps: HandlerDeps): void {
  const { runner, jobs, clock, db, events, backups } = deps;
  const recurring = (
    kind: RecurringKind,
    fn: () => Promise<unknown> | unknown,
    ready?: () => boolean,
  ) =>
    runner.register(
      kind,
      async (job) => {
        await fn();
        scheduleNext(jobs, clock, kind, job.id);
      },
      ready,
    );
  const opened = clock.monotonic();
  const settled = () => clock.monotonic() - opened >= WHOLE_FILE_AFTER_START_MS;

  const backupFailed = (error: unknown) => {
    const koda = asKodaError(error);
    db.write((tx) => emitEvent(events, tx, 'storage.backup_failed', { code: koda.code }));
    return koda;
  };

  recurring('storage.dailyRecount', () => deps.projections['agent-storage']?.());
  recurring('feed.prune', () => pruneFeed(deps.feed));
  recurring('storage.disk', () => {
    const freeBytes = deps.disk.freeBytes();
    if (freeBytes === undefined) return;
    const last = db.conn
      .prepare<[], { name: string; at: number }>(
        `select name, at from events where name in ('storage.disk_low', 'storage.disk_recovered')
         order by seq desc limit 1`,
      )
      .get();
    const low = last?.name === 'storage.disk_low';
    if (diskStateOf(freeBytes) !== 'ok') {
      if (low && last.at > clock.now() - DAY) return;
      db.write((tx) => emitEvent(events, tx, 'storage.disk_low', { freeBytes }));
    } else if (low && freeBytes >= DISK_RECOVERED) {
      db.write((tx) => emitEvent(events, tx, 'storage.disk_recovered', { freeBytes }));
    }
  });
  recurring('storage.retention', async () => {
    await deps.content?.retain();
    pruneKernelTables(db, clock.now());
    jobs.prune();
    pruneLogs(deps.logs, clock.now());
  });
  recurring('storage.runFolders', () => {
    // A program that a run left going, and a CLI that waits for the next message, still use theirs.
    const needed = db.conn.prepare(
      `select 1 from runs where id = @id and (ended_at is null or ended_at > @before)
       union all select 1 from processes where run_id = @id and ended_at is null`,
    );
    const before = clock.now() - RUN_TEMP_MS;
    return deps.runTemp.sweep((id) => needed.get({ id, before }) !== undefined);
  });
  for (const operation of ['gc', 'reconcile'] as const) {
    recurring(
      `blobs.${operation}`,
      async () => {
        await deps.content?.reconcile(deps.stopped);
        await deps.maint[operation]();
      },
      settled,
    );
  }
  const tell = (check: IntegrityCheck) => {
    const payload = { check, detailKey: 'storage.integrity_failed' };
    db.write((tx) => emitEvent(events, tx, 'storage.integrity_failed', payload));
    return check;
  };
  /**
   * L02 §5.9: what is broken in the file is told, and a text index is made again instead. When that
   * does not make it whole, it is told as well (R5718).
   */
  async function checkFile(full: boolean): Promise<IntegrityCheck | null> {
    const { failed, indexes } = await deps.wholeFile(integrityRead, { full });
    if (failed) return tell(failed);
    if (indexes.length === 0) return null;
    try {
      if (indexes.some((name) => name.startsWith('search_'))) await deps.projections.fts?.();
      for (const name of indexes.filter((one) => !one.startsWith('search_')))
        db.write(({ conn }) => conn.exec(`insert into ${name}(${name}) values('rebuild')`));
    } catch (error) {
      if (asKodaError(error).code === 'core.shutting_down') throw error;
      deps.logger.warn('storage.index_rebuild_failed', { indexes, error });
      return tell(full ? 'integrity_check' : 'quick_check');
    }
    deps.logger.warn('storage.index_rebuilt', { indexes });
    const again = await deps.wholeFile(integrityRead, { full });
    if (again.failed) return tell(again.failed);
    return again.indexes.length > 0 ? tell(full ? 'integrity_check' : 'quick_check') : null;
  }
  recurring(
    'storage.weeklyCheck',
    async () => {
      await checkFile(true);
      const lost = await deps.maint.sample(deps.random());
      if (lost > 0) deps.logger.warn('storage.blobs_lost', { count: lost });
    },
    settled,
  );
  recurring(
    'storage.dailyBackup',
    async () => {
      if (!deps.settings.backupAuto()) return;
      // One for each date, not one for each 24 h: that would come a little later every day.
      const dateOf = (ms: number) => toIso(ms).slice(0, 10);
      const today = dateOf(clock.now());
      if (backups.list().some((b) => b.kind === 'daily' && dateOf(b.createdAtMs) === today)) return;
      try {
        await backups.create('daily');
      } catch (error) {
        deps.logger.warn('daily backup failed', { code: backupFailed(error).code });
      }
    },
    settled,
  );

  runner.register('storage.backup', async () => {
    try {
      await backups.create('manual');
    } catch (error) {
      throw backupFailed(error);
    }
  });

  runner.register('storage.export', async (job, ctx) => {
    if (!deps.exportGrants.delete(job.id)) {
      throw new KodaError('path.grant_invalid', { detail: 'export job without a grant' });
    }
    const includeWorkspaceFiles = job.payload['includeWorkspaceFiles'] === true;
    const bytes = await runExport(
      deps.exportDeps,
      { dest: str(job, 'dest'), includeWorkspaceFiles },
      ctx,
    );
    db.write((tx) =>
      emitEvent(events, tx, 'storage.exported', { bytes, includeWorkspaceFiles }, 'local-desktop'),
    );
  });

  runner.register('storage.import', async (job, ctx) => {
    const archive = deps.registry.get(str(job, 'archiveId'), str(job, 'clientId'));
    await deps.importDeps.guard.run('import', () => runImport(deps.importDeps, archive, ctx));
  });

  runner.register('storage.checkIntegrity', async (job) => {
    const failed = await checkFile(job.payload['full'] === true);
    if (failed) throw new KodaError('db.corrupt', { detail: failed });
  });

  runner.register('storage.rebuildProjections', async (job) => {
    const asked = new Set(str(job, 'which').split(','));
    for (const which of REBUILD_ORDER) if (asked.has(which)) await deps.projections[which]?.();
  });
}
