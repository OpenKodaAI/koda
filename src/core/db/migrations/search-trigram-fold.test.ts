import { afterEach, describe, expect, it } from 'vitest';
import { migratedTestDb, type MigratedTestDb } from '../testing';
import { runMigrations } from '../migrate';
import { MIGRATIONS } from '.';

/** `20261214000800_search_trigram_fold` on a database that already holds search documents. */

const FOLD = '20261214000800_search_trigram_fold';

let t: MigratedTestDb;
afterEach(() => t.close());

const infix = (text: string) =>
  t.db.conn
    .prepare(
      `select d.title from search_titles_tri f join search_docs d on d.rowid = f.rowid
       where search_titles_tri match ? order by d.title`,
    )
    .pluck()
    .all(`"${text}"`);

describe(FOLD, () => {
  it('recreates the trigram table accent-folded and repopulates it from search_docs', () => {
    t = migratedTestDb({ migrations: MIGRATIONS.filter((m) => m.id < FOLD) });
    const insert = t.db.conn.prepare(
      `insert into search_docs (kind, entity_id, title, body, keywords, updated_at)
       values ('conversation', ?, ?, '', '', 0)`,
    );
    t.db.write(() => {
      insert.run('cnv_1', 'Relatório trimestral');
      insert.run('cnv_2', 'Relatorio anual');
    });
    expect(infix('latorio')).toEqual(['Relatorio anual']);

    const result = runMigrations(t.db, {
      migrations: MIGRATIONS.filter((m) => m.id <= FOLD),
      appVersion: 'test',
      clock: t.clock,
      logger: t.logger,
      backupDir: t.dir,
      dbFile: t.file,
    });
    expect(result.applied).toEqual([FOLD]);
    expect(infix('latorio')).toEqual(['Relatorio anual', 'Relatório trimestral']);
    expect(infix('LATÓRIO')).toEqual(['Relatorio anual', 'Relatório trimestral']);
    // The search_docs triggers still feed the new table.
    t.db.write(() => insert.run('cnv_3', 'Relatórios antigos'));
    expect(infix('latorios')).toEqual(['Relatórios antigos']);
    t.db.write(() => t.db.conn.prepare("delete from search_docs where entity_id = 'cnv_3'").run());
    expect(infix('latorios')).toEqual([]);
    expect(
      String(
        t.db.conn
          .prepare("select sql from sqlite_schema where name = 'search_titles_tri'")
          .pluck()
          .get(),
      ),
    ).toContain("tokenize = 'trigram remove_diacritics 1'");
  });
});
