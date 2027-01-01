import { onTestFinished, expect, it } from 'vitest';
import { runMigrations } from '../migrate';
import { migratedTestDb } from '../testing';
import { MIGRATIONS } from '.';

const old = MIGRATIONS.filter((migration) => migration.id < '20261229');
const additions = MIGRATIONS.filter((migration) => migration.id.startsWith('20261229'));

const connection = `insert into provider_connections(id,brand,name,created_at,updated_at) values('prv_1','openai','A',1,1);
  insert into provider_credentials(id,connection_id,kind,label,created_at,updated_at) values('crd_1','prv_1','cli','Plan',1,1);`;

function schemaFixture() {
  const t = migratedTestDb({ migrations: old });
  onTestFinished(() => t.close());
  const exec = (sql: string) => {
    t.db.write(({ conn }) => {
      conn.exec(sql);
    });
  };
  exec(connection);
  const upgrade = () =>
    runMigrations(t.db, {
      migrations: [...old, ...additions],
      appVersion: 'test',
      clock: t.clock,
      logger: t.logger,
      backupDir: t.dir,
      dbFile: t.file,
    });
  const count = (table: string) =>
    t.db.conn.prepare<[], number>(`select count(*) from ${table}`).pluck().get();
  return { t, exec, upgrade, count };
}

it('M7 to M8: adds the alert rules, their state and one projection row, once', () => {
  const { t, exec, upgrade, count } = schemaFixture();
  expect(upgrade().applied).toEqual(additions.map((m) => m.id));
  expect(upgrade()).toMatchObject({ applied: [], backupPath: null });
  exec("insert into usage_alert_rules(provider_id,updated_at) values('prv_1',1)");
  exec("insert into usage_alert_state values('prv_1','crd_1','5h','1766966400000',1)");
  expect(t.db.conn.prepare('select enabled,threshold from usage_alert_rules').get()).toEqual({
    enabled: 1,
    threshold: 0.8,
  });
  exec("delete from provider_credentials where id='crd_1'");
  expect(count('usage_alert_state')).toBe(0);
  exec("delete from provider_connections where id='prv_1'");
  expect(count('usage_alert_rules')).toBe(0);
  expect(t.db.conn.pragma('foreign_key_check')).toEqual([]);
});

it('L21 §5.6: a zone change has a different target and a cursor only while it runs', () => {
  const { exec, upgrade, count } = schemaFixture();
  upgrade();
  for (const sql of [
    "insert into usage_alert_rules values('prv_1',1,0.6,1)",
    "insert into usage_alert_state values('prv_1','crd_1','5h','soon',1)",
    "insert into usage_projection_state(id,zone) values(2,'UTC')",
    "insert into usage_projection_state(id,zone,target_zone) values(1,'UTC','UTC')",
    "insert into usage_projection_state(id,zone,cursor) values(1,'UTC','use_1')",
    "insert into usage_projection_state(id,zone,frozen_before) values(1,'UTC','2026-12-29')",
  ])
    expect(() => exec(sql), sql).toThrow(/check/i);
  exec(
    "insert into usage_projection_state values(1,'UTC','America/Sao_Paulo','use_1','2025-11-24T00')",
  );
  expect(count('usage_projection_state')).toBe(1);
});
