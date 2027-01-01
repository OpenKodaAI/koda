import { onTestFinished } from 'vitest';
import { migratedTestDb } from '../testing';
import { runMigrations } from '../migrate';
import { MIGRATIONS, type Migration } from '.';

export const old = MIGRATIONS.filter((migration) => migration.id < '20261224');
export const additions = MIGRATIONS.filter((migration) => migration.id.startsWith('20261224'));
export const provider = `insert into provider_connections(id,brand,name,created_at,updated_at)
   values('p','acp','Test ACP',0,0);`;
export const login = `insert into provider_credentials(id,connection_id,label,kind,runtime,config_dir,created_at,updated_at)
   values(?, 'p', ?, 'cli','codex',?,0,0)`;
export const repo = `insert into repos(id,path,name,owner,object_format,default_branch,created_at,updated_at)
   values('r','/project','project','local','sha256','main',0,0);`;
export const tree = `insert into worktrees(id,repo_id,name,path,branch,base_branch,origin_kind,is_primary,base_sha,created_at,updated_at)
   values(?,'r',?,'/project','main','main',?,?,?,0,0)`;

export function schemaFixture() {
  const t = migratedTestDb({ migrations: old });
  onTestFinished(() => t.close());
  function upgrade(migrations: readonly Migration[] = [...old, ...additions]) {
    return runMigrations(t.db, {
      migrations,
      appVersion: 'test',
      clock: t.clock,
      logger: t.logger,
      backupDir: t.dir,
      dbFile: t.file,
    });
  }
  function exec(sql: string) {
    t.db.write(({ conn }) => {
      conn.exec(sql);
    });
  }
  function scalar(sql: string) {
    return t.db.conn.prepare(sql).pluck().get();
  }

  return { t, upgrade, exec, scalar };
}
