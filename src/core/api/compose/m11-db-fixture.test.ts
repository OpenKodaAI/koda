import { copyFileSync, readFileSync, readdirSync, rmSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { describe, expect, it, onTestFinished } from 'vitest';
import { defaultRoutes, startFakeProviderServer } from '../../../../test/fake-provider-http';
import { MIGRATIONS, SCHEMA_HEAD, migratedTestDb } from '../../db/testing';
import { migrationChecksum, openDb, runMigrations } from '../../db';
import { tempDir, testKernel } from '../../kernel/testing';
import { connectFakeOllama, openTestCore } from '../testing';
import { desktopFixture } from './m4-fixture';
import { runS1 } from './m11-s1-fixture';

/**
 * A database of each released schema (L28 §5.7, R4573), which every later version has to open.
 * `node scripts/db-fixture.mjs` writes the one of this schema: a vault, a connection, an agent, a
 * conversation and the run of S1. All of it is made up.
 */

const FOLDER = resolve(import.meta.dirname, '../../../../test/fixtures/db');
/** Opens the vault of each of these files. It protects nothing. */
const RECOVERY = 'correct horse battery staple';
const WRITES = process.env['KODA_WRITE_DB_FIXTURE'] === '1';
const desktop = desktopFixture(() => startFakeProviderServer([...defaultRoutes]));
const own = `v${SCHEMA_HEAD}.sqlite`;
const files = readdirSync(FOLDER).filter((name) => /^v\d{14}_\w+\.sqlite$/.test(name));

it.runIf(WRITES)('writes the database of this schema', async () => {
  const t = await desktop();
  await t.client.vault.setRecoveryPassphrase({ passphrase: RECOVERY });
  await runS1(t, 'Fixture');
  const target = join(FOLDER, own);
  await t.restart(false, {
    locked: true,
    closed(dataDir) {
      rmSync(target, { force: true });
      const db = openDb(join(dataDir, 'koda.db'), testKernel());
      try {
        db.conn.prepare('vacuum into ?').run(target);
      } finally {
        db.close();
      }
    },
  });
});

/** A copy that a test may change. */
function copyOf(name: string) {
  const dir = tempDir('koda-db-');
  onTestFinished(() => dir.cleanup());
  const file = join(dir.path, 'koda.db');
  copyFileSync(join(FOLDER, name), file);
  return { dir: dir.path, file };
}
type Open = ReturnType<typeof openDb>;
/** What SQLite says that is there. Spaces are how a migration was typed, and no difference. */
const schemaOf = ({ conn }: Open) =>
  conn
    .prepare<[], { type: string; name: string; sql: string | null }>(
      'select type, name, tbl_name, sql from sqlite_schema order by type, name',
    )
    .all()
    .map((row) => ({ ...row, sql: row.sql?.replace(/\s+/g, ' ').trim() ?? null }));

describe.skipIf(WRITES)('the databases of the released schemas', () => {
  it('has the one of the newest schema that was released, and each is a part of this one', () => {
    expect(files.length).toBeGreaterThan(0);
    const known = MIGRATIONS.map((one) => ({ id: one.id, checksum: migrationChecksum(one) }));
    for (const name of files) {
      const db = openDb(copyOf(name).file, testKernel());
      onTestFinished(() => db.close());
      const applied = db.conn.prepare('select id, checksum from schema_migrations order by id');
      const rows = applied.all() as typeof known;
      expect(rows).toEqual(known.slice(0, rows.length));
      expect(name).toBe(`v${rows.at(-1)?.id ?? ''}.sqlite`);
    }
  });

  it.each(files)(
    'L28 AC 10: %s becomes the schema of a new database, and a run of S1 works in it',
    { timeout: 60_000 },
    async (name) => {
      const { dir, file } = copyOf(name);
      const kernel = testKernel();
      const db = openDb(file, kernel);
      try {
        const how = { appVersion: '99.0.0', backupDir: dir, dbFile: file, ...kernel };
        expect(runMigrations(db, { ...how, migrations: MIGRATIONS }).head).toBe(SCHEMA_HEAD);
        const fresh = migratedTestDb();
        onTestFinished(fresh.close);
        expect(schemaOf(db)).toEqual(schemaOf(fresh.db));
        expect(db.conn.pragma('quick_check')).toEqual([{ quick_check: 'ok' }]);
        expect(db.conn.pragma('foreign_key_check')).toEqual([]);
      } finally {
        db.close();
      }

      // The real Core opens the file as it was released, and what a person had is there.
      const t = await desktop();
      await t.restart(false, {
        locked: true,
        closed(dataDir) {
          for (const end of ['-wal', '-shm'])
            rmSync(join(dataDir, `koda.db${end}`), { force: true });
          copyFileSync(join(FOLDER, name), join(dataDir, 'koda.db'));
        },
      });
      await t.client.vault.unlock({ recoveryPassphrase: RECOVERY });
      const before = (await t.client.agents.list({})).items;
      expect(before.map((agent) => agent.name)).toEqual(['Fixture']);
      const [dm] = (await t.client.conversations.list({})).items;
      const old = dm && (await t.client.messages.list({ conversationId: dm.id })).items;
      expect(JSON.stringify(old)).toContain('Done: notes.md is written.');
      // The server of its connection is gone since then, so the next agent has another one.
      await runS1(t, 'Next', await connectFakeOllama(t.client, t.server.url, 'Next'));
    },
  );

  it('L28 AC 10: refuses a database of a newer Koda, and leaves every byte of it', () => {
    const { dir, file } = copyOf(files.at(-1) ?? '');
    const db = openDb(file, testKernel());
    db.conn
      .prepare('insert into schema_migrations values (?, ?, 0, ?, 0)')
      .run('99991231235959_later_init', 'x', '99.0.0');
    db.close();
    const before = readFileSync(file);
    expect(() => openTestCore({}, dir)).toThrow(
      expect.objectContaining({ code: 'db.newer_than_app' }) as Error,
    );
    expect(readFileSync(file).equals(before)).toBe(true);
    expect(readdirSync(dir, { recursive: true }).filter((name) => String(name).endsWith('.db'))).toEqual(['koda.db']); // prettier-ignore
  });
});
