import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { migratedTestDb, type MigratedTestDb } from '../testing';
import { runMigrations } from '../migrate';
import { MIGRATIONS } from '.';

/** The M2 schema (m2-work-breakdown §2.4; L04 §2, L21 §2): indexes, omissions, upgrade. */

const M2_FIRST = '20261218000000_providers_init';
const M2_IDS = [M2_FIRST, '20261218000100_model_defaults', '20261218000200_usage_init'];

let t: MigratedTestDb;
beforeEach(() => {
  t = migratedTestDb({ migrations: MIGRATIONS.filter((m) => m.id < '20261222') });
});
afterEach(() => t.close());

function columns(table: string): string[] {
  return (t.db.conn.pragma(`table_info(${table})`) as { name: string }[]).map((c) => c.name);
}

function indexes(table: string): string[] {
  return (
    t.db.conn
      .prepare(
        "select name from sqlite_schema where type = 'index' and tbl_name = ? and sql is not null",
      )
      .pluck()
      .all(table) as string[]
  ).sort();
}

function sqlOf(name: string): string {
  return String(
    t.db.conn.prepare('select sql from sqlite_schema where name = ?').pluck().get(name),
  );
}

describe('M2 schema', () => {
  it('declares the L04 and L21 indexes', () => {
    expect(indexes('provider_connections')).toEqual(['provider_connections_name']);
    expect(sqlOf('provider_connections_name')).toMatch(/UNIQUE INDEX .*\(lower\(name\)\)/);
    expect(indexes('provider_credentials')).toEqual([
      'provider_credentials_connection',
      'provider_credentials_label',
    ]);
    expect(sqlOf('provider_credentials_label')).toMatch(/\(connection_id, lower\(label\)\)/);
    expect(indexes('models')).toEqual(['models_catalogue_key', 'models_connection_enabled']);
    expect(indexes('price_rules')).toEqual([
      'price_rules_key_effective',
      'price_rules_key_version',
    ]);
    expect(indexes('plan_periods')).toEqual(['plan_periods_connection_from']);
    expect(indexes('usage_events')).toEqual(
      [
        'usage_events_idempotency_key',
        'usage_events_at',
        'usage_events_agent_at',
        'usage_events_provider_at',
        'usage_events_model_at',
        'usage_events_project_at',
        'usage_events_session',
        'usage_events_run',
        'usage_events_root_run',
        'usage_events_automation_run',
        'usage_events_task',
        'usage_events_local_bucket',
      ].sort(),
    );
    expect(sqlOf('usage_events_idempotency_key')).toMatch(/^CREATE UNIQUE INDEX/);
  });

  it('leaves out what targets a later milestone (R98 b)', () => {
    expect(columns('provider_credentials')).not.toContain('host_id');
    const tables = t.db.conn.prepare("select name from sqlite_schema where type = 'table'").pluck();
    const names = tables.all() as string[];
    for (const later of ['usage_alert_rules', 'usage_alert_state', 'sync_jobs', 'acp_agents'])
      expect(names).not.toContain(later);
  });

  it('carries every L21 §2.1 ledger column, the three generated ones included', () => {
    const all = t.db.conn.pragma('table_xinfo(usage_events)') as { name: string; hidden: number }[];
    const generated = all.filter((c) => c.hidden === 3).map((c) => c.name);
    expect(generated.sort()).toEqual(['billed_micro', 'equivalent_micro', 'tokens_total']);
    for (const column of [
      'origin',
      'fallback_hop',
      'mirror_flag',
      'calls',
      'local_bucket',
      'local_weekday',
      'price_rule_version',
      'estimate_reason',
    ])
      expect(all.map((c) => c.name)).toContain(column);
  });

  it('seeds the one model_defaults row with nothing chosen and effort medium', () => {
    expect(t.db.conn.prepare('select * from model_defaults').all()).toEqual([
      {
        id: 1,
        chat_model_id: null,
        coding_model_id: null,
        fast_model_id: null,
        title_model_id: null,
        fallback_model_id: null,
        fallback_enabled: 1,
        fallback_allow_crossing: 0,
        effort: 'medium',
        rev: 1,
        updated_at: 0,
        // R102 at M3 (`20261221000700_providers_row_mac`).
        mac: 'unsigned',
      },
    ]);
  });
});

describe('M1 → M2 upgrade', () => {
  it('applies the three M2 migrations on an M1 database and keeps its rows', () => {
    t.close();
    t = migratedTestDb({ migrations: MIGRATIONS.filter((m) => m.id < M2_FIRST) });
    t.db.write(() =>
      t.db.conn
        .prepare(
          "insert into settings (key, value, updated_at, updated_by) values ('theme', '\"dark\"', 0, 'user')",
        )
        .run(),
    );
    const result = runMigrations(t.db, {
      migrations: MIGRATIONS.filter((m) => m.id < '20261221000000'),
      appVersion: 'test',
      clock: t.clock,
      logger: t.logger,
      backupDir: t.dir,
      dbFile: t.file,
    });
    expect(result.applied).toEqual(M2_IDS);
    expect(t.db.conn.prepare("select value from settings where key = 'theme'").pluck().get()).toBe(
      '"dark"',
    );
    expect(t.db.conn.prepare('select count(*) from model_defaults').pluck().get()).toBe(1);
    expect(t.db.conn.pragma('foreign_key_check')).toEqual([]);
  });
});
