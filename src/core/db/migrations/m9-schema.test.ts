import { onTestFinished, expect, it } from 'vitest';
import { runMigrations } from '../migrate';
import { migratedTestDb } from '../testing';
import { MIGRATIONS } from '.';

const old = MIGRATIONS.filter((migration) => migration.id < '20261230');
const additions = MIGRATIONS.filter((migration) => migration.id.startsWith('20261230'));

const base = `insert into agents(id,name,name_key,role,mascot_seed,mascot_shape,mascot_hue,output_dir,sort_key,created_at,updated_at)
    values('agt_1','Ada','ada','Writer','s','bean','fog','/out',1,0,0);
  insert into conversations(id,kind,title,updated_at,created_at) values('cnv_1','dm','T',0,0);
  insert into sessions(id,conversation_id,opened_reason,seed,created_at) values('ses_1','cnv_1','new','empty',0);
  insert into provider_connections(id,brand,name,created_at,updated_at) values('prv_1','openai','A',1,1);
  insert into runs(id,session_id,conversation_id,agent_id,trigger,initiating_principal,queue_ord,runtime,model_id,provider_connection_id,effort,permission_mode,root_run_id,queued_at,updated_at) values
    ('run_1','ses_1','cnv_1','agt_1','user','local-desktop',1,'native','prv_1:m','prv_1','medium','ask','run_1',0,0),
    ('run_2','ses_1','cnv_1','agt_1','user','local-desktop',2,'native','prv_1:m','prv_1','medium','ask','run_2',0,0);`;

function schemaFixture() {
  const t = migratedTestDb({ migrations: old });
  onTestFinished(() => t.close());
  const exec = (sql: string) => {
    t.db.write(({ conn }) => {
      conn.exec(sql);
    });
  };
  exec(base);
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
const session = (id: string, extra: Record<string, string>) => {
  const row = {
    id: `'${id}'`,
    kind: "'browser'",
    run_id: "'run_1'",
    session_id: "'ses_1'",
    agent_id: "'agt_1'",
    driver: "'playwright'",
    started_at: '1',
    ...extra,
  };
  return `insert into computer_sessions(${Object.keys(row).join()}) values(${Object.values(row).join()})`;
};
const desktop = { kind: "'desktop'", driver: "'generic'", display_id: "'1'" };

it('M8 to M9: adds profiles and sessions once, and they go with their agent', () => {
  const { t, exec, upgrade, count } = schemaFixture();
  expect(upgrade().applied).toEqual(additions.map((m) => m.id));
  expect(upgrade()).toMatchObject({ applied: [], backupPath: null });
  exec(
    "insert into browser_profiles(id,kind,agent_id,created_at) values('bpr_1','agent','agt_1',1)",
  );
  exec("insert into browser_profiles(id,kind,created_at) values('bpr_2','shared',1)");
  exec(session('cus_1', { profile_id: "'bpr_2'" }));
  exec("delete from browser_profiles where id='bpr_2'");
  expect(t.db.conn.prepare('select profile_id from computer_sessions').pluck().get()).toBeNull();
  exec("delete from agents where id='agt_1'");
  expect(count('browser_profiles')).toBe(0);
  expect(count('computer_sessions')).toBe(0);
  expect(t.db.conn.pragma('foreign_key_check')).toEqual([]);
});

it('L23 §5.5: an approval keeps its row and gets a mark for a session grant that only a yes can have', () => {
  const { t, exec, upgrade, count } = schemaFixture();
  exec(`insert into approvals(id,kind,blocking,run_id,reason_codes,details,options,requested_at,state,answer)
    values('apr_1','tool',1,'run_1','[]','[]','[]',0,'answered','allow-once'),
      ('apr_2','tool',1,'run_1','[]','[]','[]',0,'pending',null),
      ('apr_3','tool',1,'run_1','[]','[]','[]',0,'answered','deny')`);
  upgrade();
  expect(count('approvals')).toBe(3);
  expect(t.db.conn.prepare('select sum(session_grant) from approvals').pluck().get()).toBe(0);
  const mark = (id: string) => () =>
    exec(`update approvals set session_grant = 1 where id = '${id}'`);
  mark('apr_1')();
  expect(mark('apr_2')).toThrow(/check/i);
  expect(mark('apr_3')).toThrow(/check/i);
  expect(() => exec("update approvals set session_grant = 2 where id = 'apr_1'")).toThrow(/check/i);
  expect(t.db.conn.pragma('foreign_key_check')).toEqual([]);
});

it('L23 §2.1: one shared profile and one of each agent for each machine, and names once', () => {
  const { exec, upgrade } = schemaFixture();
  upgrade();
  const add = (id: string, columns: string, values: string) => () =>
    exec(`insert into browser_profiles(id,created_at,${columns}) values('${id}',1,${values})`);
  add('bpr_1', 'kind', "'shared'")();
  add('bpr_2', 'kind,host_id', "'shared','hst_1'")();
  expect(add('bpr_3', 'kind', "'shared'")).toThrow(/unique/i);
  add('bpr_4', 'kind,agent_id', "'agent','agt_1'")();
  add('bpr_5', 'kind,agent_id,host_id', "'agent','agt_1','hst_1'")();
  expect(add('bpr_6', 'kind,agent_id', "'agent','agt_1'")).toThrow(/unique/i);
  add('bpr_7', 'kind,name,name_key', "'named','Work','work'")();
  expect(add('bpr_8', 'kind,name,name_key', "'named','WORK','work'")).toThrow(/unique/i);
  expect(add('bpr_9', 'kind', "'named'")).toThrow(/check/i);
  expect(add('bpr_9', 'kind,name,name_key', "'shared','X','x'")).toThrow(/check/i);
  expect(add('bpr_9', 'kind', "'agent'")).toThrow(/check/i);
});

it('L23 §4.1: a state says what it needs, and one run at a time has the screen', () => {
  const { exec, upgrade, count } = schemaFixture();
  upgrade();
  for (const [name, extra] of Object.entries({
    'ended without a reason': { state: "'ended'", ended_at: '2' },
    'a reason before the end': { end_reason: "'failed'" },
    'paused without a cause': { state: "'paused'" },
    'taken over without a request': { state: "'taken_over'" },
    'a browser with a screen': { display_id: "'1'" },
    'a browser moved by hand': { driver: "'generic'" },
    'a screen with a profile': { ...desktop, profile_id: "'bpr_1'" },
    'grants of a session that asks each time': { ask_every_action: '1', grants: `'["pointer"]'` },
  } satisfies Record<string, Record<string, string>>))
    expect(() => exec(session('cus_x', extra)), name).toThrow(/check|foreign/i);
  exec(session('cus_1', desktop));
  expect(() => exec(session('cus_2', { ...desktop, run_id: "'run_2'" }))).toThrow(/unique/i);
  exec(session('cus_3', { ...desktop, run_id: "'run_2'", host_id: "'hst_1'" }));
  exec(
    "update computer_sessions set state='ended',end_reason='hotkey',ended_at=2 where id='cus_1'",
  );
  exec(session('cus_2', { ...desktop, run_id: "'run_2'" }));
  expect(count('computer_sessions')).toBe(3);
});
