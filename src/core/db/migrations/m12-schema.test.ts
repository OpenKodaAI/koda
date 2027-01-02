import { expect, it, onTestFinished } from 'vitest';
import { runMigrations } from '../migrate';
import { migratedTestDb } from '../testing';
import { MIGRATIONS } from '.';

const ULTRA = '20270102000800_model_defaults_ultra';

it('L04 §2.9: the default level can be ultra, and the row keeps its values and its MAC', () => {
  const t = migratedTestDb({ migrations: MIGRATIONS.filter((m) => m.id !== ULTRA) });
  onTestFinished(() => t.close());
  const set = (sql: string) => t.db.write(({ conn }) => conn.prepare(sql).run());
  const row = () => t.db.conn.prepare('select * from model_defaults').all();
  set(`update model_defaults set chat_model_id = 'prv_1:a', coding_model_id = 'prv_1:b',
    fast_model_id = 'prv_1:c', title_model_id = 'prv_1:d', fallback_model_id = 'prv_1:e',
    fallback_enabled = 0, fallback_allow_crossing = 1, effort = 'max', rev = 7, updated_at = 42,
    mac = 'signed'`);
  const before = row();
  expect(() => set("update model_defaults set effort = 'ultra'")).toThrow(/CHECK/);

  const upgrade = () =>
    runMigrations(t.db, {
      migrations: [...MIGRATIONS],
      appVersion: 'test',
      clock: t.clock,
      logger: t.logger,
      backupDir: t.dir,
      dbFile: t.file,
    });
  expect(upgrade().applied).toEqual([ULTRA]);
  expect(row()).toEqual(before);
  set("update model_defaults set effort = 'ultra'");
  expect(() => set("update model_defaults set effort = 'persistent'")).toThrow(/CHECK/);
  expect(() => set('insert into model_defaults (id) values (2)')).toThrow(/CHECK/);
  const sql = t.db.conn.prepare("select sql from sqlite_schema where name = 'model_defaults'");
  expect(sql.pluck().get()).toMatch(/STRICT$/);
  expect(upgrade().applied).toEqual([]);
});
