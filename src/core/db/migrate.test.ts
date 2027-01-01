import { existsSync, readFileSync, readdirSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { tempDir, testKernel } from '../kernel/testing';
import type { Migration } from './migrations';
import { kernelInit } from './migrations/20261211000000_kernel_init';
import { migrationChecksum, runMigrations, type MigrateOptions } from './migrate';
import type { Db } from './ports';
import { openDb } from './sqlite';

/** The runner is tested over one fixed migration, so new migrations never change these tests. */
const MIGRATIONS: readonly Migration[] = [kernelInit];

let dir: ReturnType<typeof tempDir>;
let kernel: ReturnType<typeof testKernel>;
let file: string;
const opened: Db[] = [];

function open(): Db {
  const db = openDb(file, kernel);
  opened.push(db);
  return db;
}

function options(
  migrations: readonly Migration[] = MIGRATIONS,
  extra: Partial<MigrateOptions> = {},
) {
  return {
    migrations,
    appVersion: '0.1.0',
    clock: kernel.clock,
    logger: kernel.logger,
    backupDir: join(dir.path, 'backups'),
    dbFile: file,
    freeDiskBytes: () => Number.MAX_SAFE_INTEGER,
    ...extra,
  } satisfies MigrateOptions;
}

const extra: Migration = {
  id: '20270101000000_test_extra',
  sql: 'CREATE TABLE extra (id TEXT PRIMARY KEY NOT NULL) STRICT;',
};

beforeEach(async () => {
  dir = tempDir();
  kernel = testKernel();
  file = join(dir.path, 'koda.db');
  const { mkdirSync } = await import('node:fs');
  mkdirSync(join(dir.path, 'backups'));
});

afterEach(() => {
  for (const db of opened.splice(0)) db.close();
  dir.cleanup();
});

function tables(db: Db): string[] {
  return (
    db.conn
      .prepare("select name from sqlite_schema where type = 'table' order by name")
      .pluck()
      .all() as string[]
  ).filter((n) => n !== 'sqlite_sequence');
}

describe('runMigrations', () => {
  it('creates the kernel tables on a fresh database, STRICT, without a backup', () => {
    const db = open();
    const result = runMigrations(db, options());
    expect(result.applied).toEqual(['20261211000000_kernel_init']);
    expect(result.head).toBe('20261211000000_kernel_init');
    expect(result.backupPath).toBeNull();
    expect(tables(db)).toEqual([
      'change_feed',
      'events',
      'kernel_meta',
      'schema_migrations',
      'settings',
    ]);
    const sql = db.conn
      .prepare("select sql from sqlite_schema where name = 'settings'")
      .pluck()
      .get();
    expect(String(sql)).toMatch(/STRICT$/);
    const row = db.conn.prepare('select * from schema_migrations').get() as Record<string, unknown>;
    expect(row).toMatchObject({
      checksum: migrationChecksum(MIGRATIONS[0]!),
      app_version: '0.1.0',
    });
  });

  it('is a no-op when re-run', () => {
    runMigrations(open(), options());
    opened.pop()?.close();
    const db = open();
    expect(runMigrations(db, options())).toEqual({
      applied: [],
      head: '20261211000000_kernel_init',
      backupPath: null,
    });
    expect(db.conn.prepare('select count(*) from schema_migrations').pluck().get()).toBe(1);
  });

  it('L02 AC 4: backs up before pending migrations and keeps the newest three', () => {
    const db = open();
    runMigrations(db, options());
    db.conn.prepare("insert into kernel_meta values ('k', '1', 0)").run();
    const result = runMigrations(db, options([...MIGRATIONS, extra]));
    expect(result.applied).toEqual([extra.id]);
    expect(result.backupPath).not.toBeNull();
    expect(String(result.backupPath)).toMatch(
      /[/\\]\d{8}T\d{9}Z_20261211000000_kernel_init_0\.1\.0\.db$/,
    );
    const backup = openDb(String(result.backupPath), kernel);
    expect(backup.conn.prepare('select count(*) from schema_migrations').pluck().get()).toBe(1);
    expect(backup.conn.prepare('select value from kernel_meta').pluck().get()).toBe('1');
    backup.close();

    const more = [2, 3, 4].map((i) => ({
      id: `2027010100000${i}_test_more`,
      sql: `CREATE TABLE more${i} (x INTEGER) STRICT;`,
    }));
    for (let i = 1; i <= more.length; i++) {
      kernel.clock.advance(1000);
      runMigrations(db, options([...MIGRATIONS, extra, ...more.slice(0, i)]));
    }
    expect(readdirSync(join(dir.path, 'backups'))).toHaveLength(3);
  });

  it('reports each step as it starts: the backup on its own, then every pending migration', () => {
    const db = open();
    const fresh: unknown[] = [];
    runMigrations(db, options(MIGRATIONS, { onStep: (step) => fresh.push(step) }));
    // A new database: no backup.
    expect(fresh).toEqual([{ phase: 'migrate', index: 0, of: 1, id: kernelInit.id }]);
    const seen: string[] = [];
    const more = { id: '20270101000001_test_more', sql: 'CREATE TABLE more1 (x INTEGER) STRICT;' };
    runMigrations(
      db,
      options([...MIGRATIONS, extra, more], {
        onStep: (step) => {
          // The backup file appears only after its step was reported.
          const files = readdirSync(join(dir.path, 'backups')).length;
          seen.push(step.phase === 'backup' ? `backup:${files}` : `${step.index}/${step.of}`);
        },
      }),
    );
    expect(seen).toEqual(['backup:0', '0/2', '1/2']);
    const none: unknown[] = [];
    runMigrations(db, options([...MIGRATIONS, extra, more], { onStep: (s) => none.push(s) }));
    expect(none).toEqual([]);
  });

  it('names the backup after the app version, made safe for a file name (L02 §5.4)', () => {
    const db = open();
    runMigrations(db, options());
    const result = runMigrations(
      db,
      options([...MIGRATIONS, extra], { appVersion: '1.0.0/beta 2' }),
    );
    expect(String(result.backupPath)).toMatch(/_20261211000000_kernel_init_1\.0\.0_beta_2\.db$/);
    expect(readdirSync(join(dir.path, 'backups'))).toHaveLength(1);
  });

  it('L02 AC 3: refuses a database newer than the binary and writes nothing', () => {
    const db = open();
    runMigrations(db, options([...MIGRATIONS, extra]));
    db.close();
    const before = readFileSync(file);
    const mtime = statSync(file).mtimeMs;
    const again = open();
    expect(() => runMigrations(again, options())).toThrow(
      expect.objectContaining({
        code: 'db.newer_than_app',
        messageRef: { key: 'db.newer_than_app', params: { appVersion: '0.1.0' } },
      }),
    );
    again.close();
    expect(readFileSync(file).equals(before)).toBe(true);
    expect(statSync(file).mtimeMs).toBe(mtime);
  });

  it('L02 AC 6: refuses a migration whose applied checksum changed', () => {
    const db = open();
    runMigrations(db, options());
    db.conn.prepare("update schema_migrations set checksum = 'x'").run();
    expect(() => runMigrations(db, options())).toThrow(
      expect.objectContaining({ code: 'db.migration_tampered' }),
    );

    const edited = [{ ...MIGRATIONS[0]!, sql: `${MIGRATIONS[0]!.sql}\n-- edited` }];
    db.conn
      .prepare('update schema_migrations set checksum = ?')
      .run(migrationChecksum(MIGRATIONS[0]!));
    expect(() => runMigrations(db, options(edited))).toThrow(
      expect.objectContaining({ code: 'db.migration_tampered' }),
    );
  });

  it.each([true, false])(
    'L02 AC 4: rolls back a failed migration (populated database %s)',
    (populated) => {
      const db = open();
      if (populated) runMigrations(db, options());
      const broken: Migration = {
        id: '20270101000009_test_broken',
        sql: 'CREATE TABLE ok_part (x INTEGER) STRICT; SELECT nope FROM missing;',
      };
      const { backupDir } = options();
      const snapshot = () => readFileSync(join(backupDir, readdirSync(backupDir)[0] ?? ''));
      let before: Buffer | undefined;
      const pending = options([...MIGRATIONS, broken], {
        onStep(step) {
          if (populated && step.phase === 'migrate') before = snapshot();
        },
      });
      expect(() => runMigrations(db, pending)).toThrow(
        expect.objectContaining({ code: 'db.migration_failed' }),
      );
      if (populated) {
        expect(before?.length).toBeGreaterThan(0);
        expect(before?.equals(snapshot())).toBe(true);
      }
      expect(tables(db)).not.toContain('ok_part');
      expect(db.conn.prepare('select id from schema_migrations').pluck().all()).toEqual([
        '20261211000000_kernel_init',
      ]);
    },
  );

  it('refuses to migrate a non-empty database without disk space for the backup', () => {
    const db = open();
    runMigrations(db, options());
    expect(() =>
      runMigrations(db, options([...MIGRATIONS, extra], { freeDiskBytes: () => 1024 })),
    ).toThrow(expect.objectContaining({ code: 'storage.disk_full' }));
    expect(existsSync(join(dir.path, 'backups'))).toBe(true);
    expect(readdirSync(join(dir.path, 'backups'))).toEqual([]);
  });

  it('rejects malformed or duplicate migration ids', () => {
    const db = open();
    expect(() => runMigrations(db, options([{ id: 'bad', sql: '' }]))).toThrow(/bad migration id/);
    expect(() => runMigrations(db, options([...MIGRATIONS, ...MIGRATIONS]))).toThrow(/duplicate/);
  });
});

it('L02 AC 32: pre-migration backups omit managed runtime paths on a partial head', () => {
  const db = open();
  runMigrations(db, options());
  db.conn.exec(
    "CREATE TABLE mcp_runtimes(path TEXT); INSERT INTO mcp_runtimes VALUES('/fixture/private-runtime/node')",
  );
  const { backupPath } = runMigrations(db, options([...MIGRATIONS, extra]));
  if (!backupPath) throw new Error('missing backup');
  expect(readFileSync(backupPath).includes('/fixture/private-runtime/node')).toBe(false);
  expect(db.conn.prepare('SELECT count(*) FROM mcp_runtimes').pluck().get()).toBe(1);
});
