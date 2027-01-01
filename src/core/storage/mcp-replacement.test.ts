import { mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { basename, join } from 'node:path';
import Database from 'better-sqlite3';
import { it, expect, beforeEach, afterEach } from 'vitest';
import { createEventStore, createKernelMeta } from '../db';
import { migratedTestDb, seedSession, type MigratedTestDb } from '../db/testing';
import { storageLayout } from './layout';
import { createWholeFile } from './whole-file';
import { createBackups } from './backups';
import { createDiskMonitor } from './disk';
import { buildExportDb } from './export';
import { sealNext } from './seal';

let t: MigratedTestDb;
const marker = '/fixture/mcp-install/runtime/node';
const cli = '/fixture/user-install/cli';
const privateRoot = '/fixture/temporary-session-folders';
const cleanupRecords = ['skill_materializations', 'skill_external_edits', 'cli_attachment_copies'];
beforeEach(() => {
  t = migratedTestDb();
  t.db.conn
    .exec(`insert into skills(id,name,scope,source,created_at,updated_at) values ('s','skill','global','custom',1,1);
   insert into skill_materializations values ('${privateRoot}','s','/dir',1,lower(hex(zeroblob(32))),2,0,'lease');
   insert into skill_external_edits values ('${privateRoot}','s','/dir',lower(hex(zeroblob(32))),1,2,'revision');`);
  t.db.conn.prepare("insert into cli_attachment_copies values('/copy',?,'copy')").run(privateRoot);
  t.db.conn
    .prepare(
      "insert into runtime_installs(host_id,kind,path,path_source,platform,detected_at) values ('hst_local','codex',?,'user','linux-x64',0)",
    )
    .run(cli);
  t.db.conn
    .prepare("INSERT INTO mcp_runtimes VALUES('node','22',?,printf('%064x',0),22,0,0,null)")
    .run(marker);
  t.db.conn.prepare("INSERT INTO mcp_runtime_failures VALUES('uv',printf('%064x',1),0)").run();
});
afterEach(() => t.close());

it('L02 AC 32: backup and export exclude runtime paths and pins without touching the live database', async () => {
  const layout = storageLayout(t.dir);
  const backups = createBackups({
    ...t,
    layout,
    meta: createKernelMeta(t),
    events: createEventStore(t),
    disk: createDiskMonitor({ dataDir: t.dir, freeDiskBytes: () => undefined }),
    keepDaily: () => 1,
    wholeFile: createWholeFile(t.db, undefined),
  });
  const dest = join(t.dir, 'out');
  mkdirSync(dest);
  for (const file of [
    (await backups.create('manual')).path,
    (await backups.create('daily')).path,
    await buildExportDb(createWholeFile(t.db, undefined), dest, []),
  ]) {
    expect(readFileSync(file).includes(marker)).toBe(false);
    expect(readFileSync(file).includes(cli)).toBe(false);
    expect(readFileSync(file).includes(privateRoot)).toBe(false);
    const copy = new Database(file, { readonly: true });
    try {
      expect(copy.prepare('select count(*) from mcp_runtime_failures').pluck().get()).toBe(0);
      expect(copy.pragma('integrity_check', { simple: true })).toBe('ok');
    } finally {
      copy.close();
    }
  }
  for (const table of cleanupRecords)
    expect(
      t.db.conn
        .prepare('select count(*) from ' + table)
        .pluck()
        .get(),
    ).toBe(1);
  expect(t.db.conn.prepare('select path from mcp_runtimes').pluck().get()).toBe(marker);
  expect(t.db.conn.prepare('select path from runtime_installs').pluck().get()).toBe(cli);
});

it.each(['import', 'restore'] as const)(
  'L02 AC 22, L02 AC 34: %s seals older runtime installs out of the replacement',
  (source) => {
    const layout = storageLayout(t.dir);
    const { agentId, sessionId } = seedSession(t.db, t.ids);
    t.db.conn.exec(`
      insert into provider_connections (id,brand,name,created_at,updated_at) values ('p','acp','P',0,0);
      insert into acp_agents(id,connection_id,name,command,trusted_at,created_at) values ('a','p','A','/unreviewed',1,0);
      insert into repos(id,path,name,owner,object_format,default_branch,trust,git_config_hash,setup_script_hash_ok,archive_script_hash_ok,created_at,updated_at)
       values ('r','/fixture','R','local','sha1','main','trusted','old','setup','archive',0,0);
      insert into terminals (id,title,cwd,shell,kind,state,tmux_session,cols,rows,created_at)
       values ('t','sh','/fixture','sh','user','running','foreign',80,24,0);
    `);
    t.db.conn.exec(`
      insert into provider_credentials(id,connection_id,label,kind,runtime,config_dir,status,created_at,updated_at) values
        ('isolated','p','Private','cli','codex','/fixture/profile','ok',0,0),
        ('system','p','System','cli','codex',null,'ok',0,0);
      update provider_credentials set account='Ada',installation='codex' where kind='cli';
      insert into forge_sync(repo_id,resource,next_poll_at,interval_ms) values('r','pulls',1,3000);
    `);
    t.db.conn
      .prepare(
        `insert into runtime_sessions
      (session_id,agent_id,runtime,cwd,credential_id,permission_mode,guarantee_level,state,external_id,resumable,created_at,updated_at)
      values(?,?,'codex','/fixture','isolated','ask','partial','live','old-thread',1,0,0)`,
      )
      .run(sessionId, agentId);
    t.db.conn.prepare('vacuum into ?').run(layout.next);
    sealNext(layout, t, { source, instanceId: t.ids.ulid(), sanitizers: [] });
    const staged = new Database(layout.next, { readonly: true });
    try {
      expect(staged.prepare('select count(*) from mcp_runtimes').pluck().get()).toBe(0);
      expect(staged.prepare('select count(*) from runtime_installs').pluck().get()).toBe(0);
      expect(staged.prepare('select trusted_at from acp_agents').pluck().get()).toBeNull();
      expect(staged.prepare('select * from repos').get()).toMatchObject({
        trust: 'untrusted',
        git_config_hash: null,
        setup_script_hash_ok: null,
        archive_script_hash_ok: null,
      });
      expect(staged.prepare('select * from terminals').get()).toMatchObject({
        state: 'exited',
        tmux_session: null,
      });
      expect(
        staged.prepare('select id,config_dir,status from provider_credentials order by id').all(),
      ).toEqual([
        { id: 'isolated', config_dir: '', status: 'signed-out' },
        { id: 'system', config_dir: null, status: 'signed-out' },
      ]);
      expect(
        staged.prepare('select state,external_id,resumable from runtime_sessions').get(),
      ).toEqual({ state: 'lost', external_id: null, resumable: 0 });
      expect(
        staged
          .prepare(
            'select count(*) from provider_credentials where account is not null or installation is not null',
          )
          .pluck()
          .get(),
      ).toBe(0);
      for (const table of cleanupRecords)
        expect(
          staged
            .prepare('select count(*) from ' + table)
            .pluck()
            .get(),
        ).toBe(0);
      expect(staged.prepare('select count(*) from skills').pluck().get()).toBe(1);
      expect(staged.prepare('select count(*) from forge_sync').pluck().get()).toBe(0);
      expect(staged.pragma('foreign_key_check')).toEqual([]);
      expect(staged.prepare('select count(*) from mcp_runtime_failures').pluck().get()).toBe(0);
    } finally {
      staged.close();
    }
  },
);

it('R5496: the next backup removes the half copy that a cut left behind', async () => {
  const layout = storageLayout(t.dir);
  const left = join(layout.manual, '.staging-abc');
  mkdirSync(left, { recursive: true });
  writeFileSync(join(left, 'copy'), 'half');
  const backups = createBackups({
    ...t,
    layout,
    meta: createKernelMeta(t),
    events: createEventStore(t),
    disk: createDiskMonitor({ dataDir: t.dir, freeDiskBytes: () => undefined }),
    keepDaily: () => 1,
    wholeFile: createWholeFile(t.db, undefined),
  });
  const made = await backups.create('manual');
  expect(readdirSync(layout.manual)).toEqual([basename(made.path)]);
});
