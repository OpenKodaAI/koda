import { existsSync, mkdirSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import Database from 'better-sqlite3';
import { expect, it, onTestFinished } from 'vitest';
import { tempDir, testKernel } from '../kernel/testing';
import type { Migration } from './migrations';
import { kernelInit } from './migrations/20261211000000_kernel_init';
import { runMigrations, type MigrateOptions } from './migrate';
import { openDb } from './sqlite';

const next = (
  day: number,
  sql = `CREATE TABLE t${day} (id TEXT PRIMARY KEY NOT NULL) STRICT;`,
) => ({
  id: `202701${String(day).padStart(2, '0')}000000_test_t${day}`,
  sql,
});

function world() {
  const dir = tempDir();
  onTestFinished(() => dir.cleanup());
  const kernel = testKernel();
  const backups = join(dir.path, 'backups');
  mkdirSync(join(backups, 'pre-migrate'), { recursive: true });
  const file = join(dir.path, 'koda.db');
  /** A start of `version` that ends well, or throws. */
  const run = (
    version: string,
    migrations: readonly Migration[],
    extra: Partial<MigrateOptions> = {},
  ) => {
    kernel.clock.advance(1_000);
    const db = openDb(file, kernel);
    try {
      const result = runMigrations(db, {
        migrations: [kernelInit, ...migrations],
        appVersion: version,
        clock: kernel.clock,
        logger: kernel.logger,
        backupDir: join(backups, 'pre-migrate'),
        updateBackupDir: backups,
        dbFile: file,
        freeDiskBytes: () => undefined,
        ...extra,
      });
      db.conn
        .prepare("insert or replace into kernel_meta values ('app.version', ?, 0)")
        .run(JSON.stringify(version));
      return result;
    } finally {
      db.close();
    }
  };
  const copies = () => readdirSync(backups).filter((name) => name.endsWith('.db'));
  return { run, copies, backups, file, clock: kernel.clock };
}

it('L29 AC 14: an update keeps one copy from before it, with the version that a person had', () => {
  const { run, copies, backups } = world();
  run('1.0.0', []);
  // This version changed nothing, and it is the one to go back to.
  run('1.1.0', []);
  expect(copies()).toEqual([]);
  const { backupPath } = run('1.2.0', [next(1)]);
  expect(copies()).toEqual([expect.stringMatching(/^pre-update-1\.1\.0-\d{8}T\d{9}Z\.db$/)]);
  expect(backupPath).toBe(join(backups, copies()[0] ?? ''));
  expect(readdirSync(join(backups, 'pre-migrate'))).toEqual([]);
  const copy = new Database(String(backupPath), { readonly: true });
  expect(copy.prepare('select count(*) from schema_migrations').pluck().get()).toBe(1);
  copy.close();
  run('1.3.0', [next(1), next(2)]);
  expect(copies()).toEqual([expect.stringMatching(/^pre-update-1\.2\.0-/)]);
});

it('L29 AC 14, L02 §5.8: an update without a migration leaves no copy of the update before it', () => {
  const { run, copies, file } = world();
  run('1.0.0', []);
  run('1.1.0', [next(1)]);
  const [copy] = copies();
  expect(copy).toMatch(/^pre-update-1\.0\.0-/);
  // More starts of the same version change nothing, and nor does one that ended before it was noted.
  run('1.1.0', [next(1)]);
  const db = new Database(file);
  db.prepare("update kernel_meta set value = '\"1.0.0\"' where key = 'app.version'").run();
  db.close();
  run('1.1.0', [next(1)]);
  expect(copies()).toEqual([copy]);
  // 1.1.0 opens this database as it is, so there is nothing to restore for it.
  run('1.2.0', [next(1)]);
  expect(copies()).toEqual([]);
});

it('L29 AC 14: an update that is cut between two migrations keeps the copy from before both', () => {
  const { run, copies } = world();
  run('1.0.0', []);
  const broken = [next(1), next(2, 'CREATE NONSENSE;')];
  expect(() => run('2.0.0', broken)).toThrow('db.migration_failed');
  const before = copies();
  expect(before).toEqual([expect.stringMatching(/^pre-update-1\.0\.0-/)]);
  expect(() => run('2.0.0', broken)).toThrow('db.migration_failed');
  run('2.0.0', [next(1), next(2)]);
  expect(copies()).toEqual(before);
});

it.each([
  ['in one start', []],
  ['after a start that was cut', [next(2), next(3, 'CREATE NONSENSE;')]],
])('L02 §5.8: the copy of this update stays when the clock was ahead before it, %s', (_, cut) => {
  const { run, copies, clock } = world();
  run('1.0.0', []);
  clock.advance(24 * 3_600_000);
  run('1.1.0', [next(1)]);
  expect(copies()).toEqual([expect.stringMatching(/^pre-update-1\.0\.0-/)]);
  clock.set(clock.now() - 23 * 3_600_000);
  if (cut.length > 0) expect(() => run('1.2.0', [next(1), ...cut])).toThrow('db.migration_failed');
  run('1.2.0', [next(1), next(2), next(3)]);
  expect(copies()).toEqual([expect.stringMatching(/^pre-update-1\.1\.0-/)]);
});

it('L02 §5.8: an attempt that fails at its first migration leaves one copy, not one for each', () => {
  const { run, copies } = world();
  run('1.0.0', []);
  for (let i = 0; i < 3; i += 1)
    expect(() => run('2.0.0', [next(1, 'CREATE NONSENSE;')])).toThrow('db.migration_failed');
  expect(copies()).toHaveLength(1);
});

it('L02 §5.8: the same version writes the ordinary copy, and so does a database that came in', () => {
  const { run, copies, backups, file } = world();
  run('1.0.0', []);
  run('1.0.0', [next(1)]);
  const db = new Database(file);
  db.prepare("update kernel_meta set value = 'null' where key = 'app.version'").run();
  db.close();
  run('2.0.0', [next(1), next(2)]);
  expect(copies()).toEqual([]);
  expect(readdirSync(join(backups, 'pre-migrate'))).toHaveLength(2);
});

it('L02 §5.4: with too little space nothing is copied and nothing is migrated', () => {
  const { run, copies } = world();
  run('1.0.0', []);
  const full = { freeDiskBytes: () => 1024 };
  expect(() => run('2.0.0', [next(1)], full)).toThrow('storage.disk_full');
  expect(copies()).toEqual([]);
  expect(run('2.0.0', [next(1)]).applied).toEqual([next(1).id]);
});

it('L02 §3: storage.migrated comes once, with the last migration, and never for a new database', () => {
  const { run, file } = world();
  const seen: unknown[] = [];
  const onMigrated: MigrateOptions['onMigrated'] = (tx, moved) => {
    seen.push(moved);
    tx.conn.prepare("insert into kernel_meta values ('moved', '1', 0)").run();
  };
  run('1.0.0', [], { onMigrated });
  expect(seen).toEqual([]);
  run('2.0.0', [next(1), next(2)], { onMigrated });
  run('2.0.0', [next(1), next(2)], { onMigrated });
  expect(seen).toEqual([{ from: kernelInit.id, to: next(2).id, ms: 0 }]);
  expect(existsSync(file)).toBe(true);
});

it('L02 §5.8: the copy that the version of the person can open outlives the hotfix of a cut update', () => {
  const heads = (hotfix: readonly Migration[]) => {
    const { run, copies, backups } = world();
    run('1.0.0', []);
    expect(() => run('1.1.0', [next(1), next(2, 'CREATE NONSENSE;')])).toThrow(
      'db.migration_failed',
    );
    run('1.1.1', hotfix);
    return [
      ...copies().map((name) => {
        const copy = new Database(join(backups, name), { readonly: true });
        const applied = copy.prepare('select id from schema_migrations order by id').pluck().all();
        copy.close();
        return [name.slice(0, 'pre-update-1.0.0'.length), applied];
      }),
      readdirSync(join(backups, 'pre-migrate')).length,
    ];
  };
  const kept = ['pre-update-1.0.0', [kernelInit.id]];
  // The second migration was repaired, and the database of this start is copied too.
  expect(heads([next(1), next(2)])).toEqual([kept, 1]);
  // The second migration was taken out, so this start has none to run.
  expect(heads([next(1)])).toEqual([kept, 0]);
});
