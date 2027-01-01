import { createHash } from 'node:crypto';
import { readdirSync, rmSync, statSync, statfsSync } from 'node:fs';
import { basename, join } from 'node:path';
import { KodaError, toIso, type Clock, type Logger } from '../kernel';
import type { Migration } from './migrations';
import type { Db, WriteTx } from './ports';
import {
  dropEarlierAttempts,
  dropPreUpdatesOfAnother,
  durableCopy,
  keepOnePreUpdate,
  preUpdatePath,
  versionBefore,
} from './pre-update';

const ID = /^\d{14}_[a-z0-9]+_[a-z0-9_]+$/;
const KEEP_PRE_MIGRATE = 3;
const MIB = 1024 * 1024;

export interface MigrateOptions {
  migrations: readonly Migration[];
  appVersion: string;
  clock: Clock;
  logger: Logger;
  /** Where pre-migrate backups go (L02 §5.1 `backups/pre-migrate/`). */
  backupDir: string;
  /** Where the copy before an update goes instead (L02 §5.8, `backups/`). Absent: no such copy. */
  updateBackupDir?: string;
  /** Path of the database file (for its size); `:memory:` skips backups. */
  dbFile: string;
  /** Free bytes on the volume holding `dir`; `undefined` = unknown (check skipped). */
  freeDiskBytes?: (dir: string) => number | undefined;
  /**
   * Called as each step starts (L01 §5.2 step 5, `boot.progress`): the pre-migrate backup, then
   * each pending migration. Not called when nothing is pending.
   */
  onStep?: (step: MigrationStep) => void;
  /**
   * Called once, in the transaction of the last migration, when an existing database moved to a
   * new head (`storage.migrated`). A database that this run created did not move.
   */
  onMigrated?: (tx: WriteTx, moved: { from: string; to: string; ms: number }) => void;
}

/** A step of `runMigrations`: the backup, or migration `index` (0-based) of `of` pending. */
export type MigrationStep =
  { phase: 'backup' } | { phase: 'migrate'; index: number; of: number; id: string };

export interface MigrateResult {
  applied: string[];
  head: string | null;
  backupPath: string | null;
}

interface AppliedRow {
  id: string;
  checksum: string;
  app_version: string;
}

export function migrationChecksum(migration: Migration): string {
  return createHash('sha256').update(`${migration.id}\n${migration.sql}`).digest('hex');
}

export function defaultFreeDiskBytes(dir: string): number | undefined {
  try {
    const stats = statfsSync(dir);
    return stats.bavail * stats.bsize;
  } catch {
    return undefined;
  }
}

function validate(migrations: readonly Migration[]): Migration[] {
  const sorted = [...migrations].sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
  sorted.forEach((m, i) => {
    if (!ID.test(m.id))
      throw new KodaError('core.internal', { detail: `bad migration id ${m.id}` });
    if (i > 0 && sorted[i - 1]?.id === m.id) {
      throw new KodaError('core.internal', { detail: `duplicate migration id ${m.id}` });
    }
  });
  return sorted;
}

function readApplied(db: Db): AppliedRow[] {
  const exists = db.conn
    .prepare("select 1 from sqlite_schema where type = 'table' and name = 'schema_migrations'")
    .get();
  if (!exists) return [];
  return db.conn
    .prepare('select id, checksum, app_version from schema_migrations order by id')
    .all() as AppliedRow[];
}

function backup(
  db: Db,
  options: MigrateOptions,
  head: string,
  applied: readonly AppliedRow[],
): string {
  const { updateBackupDir, appVersion } = options;
  const size = statSync(options.dbFile).size;
  const free = (options.freeDiskBytes ?? defaultFreeDiskBytes)(options.backupDir);
  const needed = Math.ceil(size * 1.1 + 256 * MIB);
  if (free !== undefined && free < needed) {
    throw new KodaError('storage.disk_full', { params: { needed, free } });
  }
  const stamp = toIso(options.clock.now()).replace(/[-:.]/g, '');
  const update =
    updateBackupDir === undefined
      ? undefined
      : preUpdatePath({
          dir: updateBackupDir,
          from: versionBefore(db, applied),
          to: appVersion,
          stamp,
          applied,
        });
  if (update !== undefined && updateBackupDir !== undefined) {
    durableCopy(db, update);
    dropEarlierAttempts(updateBackupDir, basename(update));
    return update;
  }
  const version = appVersion.replace(/[^A-Za-z0-9.+-]/g, '_');
  const path = join(options.backupDir, `${stamp}_${head}_${version}.db`);
  durableCopy(db, path);
  const old = readdirSync(options.backupDir)
    .filter((name) => name.endsWith('.db'))
    .sort()
    .slice(0, -KEEP_PRE_MIGRATE);
  for (const name of old) rmSync(join(options.backupDir, name), { force: true });
  return path;
}

/**
 * Forward-only migration runner (L02 §4.3, §5.4). The pre-migrate backup is
 * `<ts>_<head>_<appVersion>.db`, the version being the binary that made it, and for the first
 * migrations of another version it is `pre-update-<fromVersion>-<ts>.db` (§5.8). Refuses a database with an unknown migration
 * (`db.newer_than_app`, nothing written) or a changed checksum (`db.migration_tampered`). Backs
 * up a non-empty database before the first pending migration, then applies each migration in its
 * own transaction with a foreign-key check (`db.migration_failed`, that migration rolled back).
 */
export function runMigrations(db: Db, options: MigrateOptions): MigrateResult {
  const known = validate(options.migrations);
  const byId = new Map(known.map((m) => [m.id, m]));
  const applied = readApplied(db);

  for (const row of applied) {
    const migration = byId.get(row.id);
    if (!migration) {
      throw new KodaError('db.newer_than_app', {
        params: { appVersion: row.app_version },
        detail: `unknown migration ${row.id}`,
      });
    }
    if (migrationChecksum(migration) !== row.checksum) {
      throw new KodaError('db.migration_tampered', { detail: `checksum differs for ${row.id}` });
    }
  }

  const done = new Set(applied.map((r) => r.id));
  const pending = known.filter((m) => !done.has(m.id));
  const currentHead = applied.at(-1)?.id ?? null;
  if (pending.length === 0) {
    if (options.updateBackupDir !== undefined)
      dropPreUpdatesOfAnother(options.updateBackupDir, {
        ...{ from: versionBefore(db, applied), to: options.appVersion, applied },
      });
    return { applied: [], head: currentHead, backupPath: null };
  }

  const from = versionBefore(db, applied);
  let backupPath: string | null = null;
  if (currentHead !== null && options.dbFile !== ':memory:') {
    options.onStep?.({ phase: 'backup' });
    backupPath = backup(db, options, currentHead, applied);
  }

  db.conn.exec(`create table if not exists schema_migrations (
    id          TEXT    NOT NULL PRIMARY KEY,
    checksum    TEXT    NOT NULL,
    applied_at  INTEGER NOT NULL,
    app_version TEXT    NOT NULL,
    duration_ms INTEGER NOT NULL
  ) STRICT`);

  const insert = db.conn.prepare(
    'insert into schema_migrations (id, checksum, applied_at, app_version, duration_ms) values (?, ?, ?, ?, ?)',
  );
  const names: string[] = [];
  const begun = options.clock.now();
  for (const [index, migration] of pending.entries()) {
    options.onStep?.({ phase: 'migrate', index, of: pending.length, id: migration.id });
    const started = options.clock.now();
    try {
      db.write((tx) => {
        const { conn } = tx;
        conn.exec(migration.sql);
        const violations = conn.pragma('foreign_key_check') as unknown[];
        if (violations.length > 0) throw new Error(`${violations.length} foreign key violations`);
        const ms = options.clock.now() - started;
        insert.run(migration.id, migrationChecksum(migration), started, options.appVersion, ms);
        if (currentHead !== null && index === pending.length - 1) {
          const took = Math.max(0, options.clock.now() - begun);
          options.onMigrated?.(tx, { from: currentHead, to: migration.id, ms: took });
        }
      });
    } catch (error) {
      if (error instanceof KodaError) throw error;
      throw new KodaError('db.migration_failed', {
        params: { id: migration.id },
        detail: (error as Error).message,
      });
    }
    options.logger.info('migration applied', { id: migration.id });
    names.push(migration.id);
  }
  if (options.updateBackupDir !== undefined) keepOnePreUpdate(options.updateBackupDir, from);
  return { applied: names, head: names.at(-1) ?? currentHead, backupPath };
}
