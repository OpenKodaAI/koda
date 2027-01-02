import { expect, it, onTestFinished } from 'vitest';
import { runMigrations } from '../migrate';
import { migratedTestDb } from '../testing';
import { MIGRATIONS } from './index';

it('L16 §4.1: an account that was connected with a token keeps its method when the catalogue moved it', () => {
  const t = migratedTestDb({ migrations: MIGRATIONS.filter(({ id }) => id < '20270102000100') });
  onTestFinished(() => t.close());
  const rows = [
    ['hugging-face', 'token', 0],
    ['pagerduty', 'token', 1],
    ['intercom', 'token', 2],
    ['intercom', 'oauth-mcp', 0],
    ['linear', 'token', 1],
  ] as const;
  t.db.write(({ conn }) => {
    for (const [index, [integration, method, place]] of rows.entries()) {
      conn
        .prepare(
          `insert into integration_accounts (id, integration_id, external_id, name, handle,
             auth_method, granted_scopes, status, is_default, connected_at)
           values (?, ?, ?, 'Ada', 'ada', ?, '', 'connected', 0, 1)`,
        )
        .run('acc_' + index, integration, String(index), method);
      conn
        .prepare(
          "insert into integration_connection_details (account_id, method_index, fields_json) values (?, ?, '{}')",
        )
        .run('acc_' + index, place);
    }
  });
  runMigrations(t.db, {
    ...{ migrations: [...MIGRATIONS], appVersion: 'test', clock: t.clock, logger: t.logger },
    ...{ backupDir: t.dir, dbFile: t.file },
  });
  expect(
    t.db.conn
      .prepare('select method_index from integration_connection_details order by account_id')
      .pluck()
      .all(),
  ).toEqual([1, 2, 1, 0, 1]);
});
