import { onTestFinished, describe, expect, it } from 'vitest';
import { runMigrations } from '../migrate';
import { migratedTestDb, seedSession, seedToolRun } from '../testing';
import { MIGRATIONS } from '.';

const old = MIGRATIONS.filter((migration) => migration.id < '20261225');
const additions = MIGRATIONS.filter((migration) => migration.id.startsWith('20261225'));

function schemaFixture() {
  const t = migratedTestDb({ migrations: old });
  onTestFinished(() => t.close());
  const upgrade = () =>
    runMigrations(t.db, {
      migrations: [...old, ...additions],
      appVersion: 'test',
      clock: t.clock,
      logger: t.logger,
      backupDir: t.dir,
      dbFile: t.file,
    });
  const exec = (sql: string) => {
    t.db.write(({ conn }) => {
      conn.exec(sql);
    });
  };
  const scalar = (sql: string) => t.db.conn.prepare(sql).pluck().get();
  const names = () =>
    t.db.conn
      .prepare<[], { name: string; strict: number }>(
        "select name, strict from pragma_table_list where schema='main' and type='table'",
      )
      .all();
  return { t, upgrade, exec, scalar, names };
}

const account = `insert into integration_accounts(id,integration_id,external_id,name,handle,auth_method,connected_at)
  values('acc_1','linear','org','Linear','team','token',1);`;
const task = (id: string, n: number, extra = '', values = '') =>
  `insert into tasks(id,key_n,title,state_id,status,rank,origin_principal,created_at,updated_at${extra})
   values('${id}',${n.toString()},'T','planned','planned','a','local-desktop',1,1${values});`;
const automation = (id: string, owner: string, extra = '', values = '') =>
  `insert into automations(id,owner_kind,name,prompt,trigger_kind,cron,tz,overlap,created_at,updated_at${extra})
   values('${id}','${owner}','N','P','schedule','0 9 * * *','UTC','skip',1,1${values});`;
const occurrence = (id: string, extra: string, values: string) =>
  `insert into automation_runs(id,automation_id,cause,status,created_at${extra})
   values('${id}','aut_1','schedule','queued',1${values});`;

describe('M6 to M7 schema', () => {
  it('adds 38 strict tables and two columns to a populated workspace, once', () => {
    const { t, upgrade, scalar, names } = schemaFixture();
    const { sessionId } = seedSession(t.db, t.ids);
    const before = new Set(names().map((row) => row.name));
    expect(upgrade().applied).toEqual(additions.map((m) => m.id));
    expect(upgrade()).toMatchObject({ applied: [], backupPath: null });
    const created = names().filter((row) => !before.has(row.name));
    expect(created).toHaveLength(38);
    for (const { name, strict } of created) expect(strict, name).toBe(1);
    expect(scalar('select id from sessions')).toBe(sessionId);
    expect(t.db.conn.prepare('select task_id,automation_id from conversations').get()).toEqual({
      task_id: null,
      automation_id: null,
    });
    expect(t.db.conn.pragma('foreign_key_check')).toEqual([]);
  });

  it('L18 AC 33: only a webhook routine of an agent that is off may have no token', () => {
    const { upgrade, exec, scalar } = schemaFixture();
    upgrade();
    const webhook = (id: string, author: string, enabled: number) =>
      `insert into automations(id,owner_kind,name,prompt,trigger_kind,webhook_token,overlap,
         author_kind,enabled,created_at,updated_at)
       values('${id}','agent','N','P','webhook',null,'queue','${author}',${enabled.toString()},1,1)`;
    exec(webhook('rtn_1', 'agent', 0));
    expect(() => exec(webhook('rtn_2', 'agent', 1))).toThrow(/CHECK/);
    expect(() => exec(webhook('rtn_3', 'user', 0))).toThrow(/CHECK/);
    expect(() => exec("update automations set author_kind='user'")).toThrow(/CHECK/);
    exec("update automations set author_kind='user', webhook_token='t', enabled=1");
    expect(scalar('select count(*) from automations')).toBe(1);
  });

  it('R4136: a run keeps its ledger purpose, and both parts of a mode cap go together', () => {
    const { t, upgrade, exec, scalar } = schemaFixture();
    seedToolRun(t);
    exec("update runs set permission_mode='plan', code_purpose='review'");
    upgrade();
    expect(scalar('select purpose from runs')).toBe('review');
    for (const sql of [
      "update runs set permission_mode='ask'",
      "update runs set purpose='title'",
      "update runs set mode_cap='ask'",
      "update runs set mode_cap_from='origin'",
      "update runs set mode_cap='ask', mode_cap_from='user'",
    ])
      expect(() => exec(sql), sql).toThrow(/check/i);
    exec("update runs set mode_cap='ask', mode_cap_from='origin', purpose='chat'");
    expect(t.db.conn.pragma('foreign_key_check')).toEqual([]);
  });

  it('L17 §2.4: seeds seven states and thirteen rules, and keeps one needs-you state', () => {
    const { t, upgrade, exec, scalar } = schemaFixture();
    upgrade();
    expect(scalar('select count(*) from workflow_states where id = category and built_in')).toBe(7);
    expect(scalar('select count(*) from workflow_rules')).toBe(13);
    expect(scalar('select count(*) from workflow_rules where state_id is null')).toBe(3);
    const add = (category: string) =>
      `insert into workflow_states(id,name,category,position) values('wfs_${category}','X','${category}',1)`;
    expect(() => exec(add('needs-you'))).toThrow(/unique/i);
    exec(add('in-review'));
    exec("update workflow_rules set state_id='wfs_in-review' where trigger='pr-merged'");
    exec("delete from workflow_states where id='wfs_in-review'");
    expect(scalar("select state_id from workflow_rules where trigger='pr-merged'")).toBeNull();
    exec(task('tsk_1', 1));
    expect(() => exec("delete from workflow_states where id='planned'")).toThrow(/foreign key/i);
    expect(t.db.conn.pragma('foreign_key_check')).toEqual([]);
  });

  it('L18 §2.5: moves the three consumer cursors with their position', () => {
    const { t, upgrade, exec, scalar } = schemaFixture();
    exec(`insert into kernel_meta(key,value,updated_at) values
      ('consumer.inbox','41',5),('consumer.needs-you','42',6),('consumer.activity.cursor','7',7),
      ('search.cursor','9',8)`);
    upgrade();
    expect(t.db.conn.prepare('select * from event_cursors order by consumer').all()).toEqual([
      { consumer: 'activity', last_seq: 7, updated_at: 7 },
      { consumer: 'inbox', last_seq: 41, updated_at: 5 },
      { consumer: 'needs-you', last_seq: 42, updated_at: 6 },
    ]);
    expect(scalar("select count(*) from kernel_meta where key like 'consumer.%'")).toBe(0);
    expect(scalar("select value from kernel_meta where key='search.cursor'")).toBe('9');
  });

  it('L18 §2.2: one occurrence, wall-clock time or trigger makes one run', () => {
    const { upgrade, exec } = schemaFixture();
    upgrade();
    exec(automation('aut_1', 'workspace'));
    exec(occurrence('arn_1', ',scheduled_at,local_occurrence', ",10,'2026-10-25T01:30'"));
    expect(() => exec(occurrence('arn_2', ',scheduled_at', ',10'))).toThrow(/unique/i);
    expect(() =>
      exec(occurrence('arn_3', ',scheduled_at,local_occurrence', ",20,'2026-10-25T01:30'")),
    ).toThrow(/unique/i);
    exec(occurrence('arn_4', ',trigger_ref', ",'ie:github:k'"));
    expect(() => exec(occurrence('arn_5', ',trigger_ref', ",'ie:github:k'"))).toThrow(/unique/i);
    exec(occurrence('arn_6', '', ''));
    exec(occurrence('arn_7', '', ''));
    expect(() => exec("update automation_runs set status='skipped' where id='arn_7'")).toThrow(
      /check/i,
    );
  });

  it('L18 §2.1: an id says who owns a row, and a trigger brings its fields', () => {
    const { upgrade, exec } = schemaFixture();
    upgrade();
    exec(automation('rtn_1', 'agent', ',author_kind', ",'agent'"));
    for (const sql of [
      automation('rtn_2', 'workspace'),
      automation('aut_2', 'agent'),
      automation('xyz_2', 'agent'),
      automation('aut_3', 'workspace', ',author_kind', ",'agent'"),
      automation('aut_3', 'workspace', ',skip_if_unchanged', ',1'),
      automation('aut_3', 'workspace', ',paused_reason', ",'user'"),
      automation('aut_3', 'workspace', ',max_runs_per_hour', ',201'),
      automation('aut_3', 'workspace').replace("'schedule'", "'webhook'"),
      automation('aut_3', 'workspace').replace("'schedule'", "'event'"),
      automation('aut_3', 'workspace').replace("'0 9 * * *'", 'null'),
    ])
      expect(() => exec(sql), sql).toThrow(/check/i);
  });

  it('L17 §4.6: one waiting change per field, one behind a push in flight, many comments', () => {
    const { upgrade, exec, scalar } = schemaFixture();
    upgrade();
    exec(account);
    exec(`insert into task_source_links(id,source,account_id,scope_kind,scope_id,scope_name,transport,state_map,created_at,updated_at)
      values('tsl_1','linear','acc_1','linear-team','t','T','api','{}',1,1)`);
    exec(task('tsk_1', 1, ',source,external_ref,external_link_id', ",'linear','r','tsl_1'"));
    expect(() => exec(task('tsk_2', 2, ',source,external_ref', ",'linear','r'"))).toThrow(
      /unique/i,
    );
    expect(() => exec(task('tsk_2', 2, ',source', ",'linear'"))).toThrow(/check/i);
    expect(() =>
      exec("update task_source_links set two_way=1, two_way_ack_at=null where id='tsl_1'"),
    ).toThrow(/check/i);
    const row = (id: string, field: string, state: string) =>
      exec(`insert into task_sync_outbox(id,task_id,link_id,field,value,value_hash,author,koda_at,state,created_at)
        values('${id}','tsk_1','tsl_1','${field}','"v"','h','user',1,'${state}',1)`);
    row('tso_1', 'title', 'sending');
    row('tso_2', 'title', 'pending');
    expect(() => row('tso_3', 'title', 'awaiting-user')).toThrow(/unique/i);
    expect(() => row('tso_3', 'title', 'sending')).toThrow(/unique/i);
    row('tso_3', 'comment', 'pending');
    row('tso_4', 'comment', 'pending');
    row('tso_5', 'title', 'sent');
    expect(() => row('tso_6', 'comment', 'conflict')).toThrow(/check/i);
    exec("delete from integration_accounts where id='acc_1'");
    expect(scalar('select count(*) from task_sync_outbox')).toBe(0);
    expect(scalar('select external_link_id from tasks')).toBeNull();
  });

  it('keeps a task when its run, conversation and agent go, and clears what pointed at them', () => {
    const { t, upgrade, exec, scalar } = schemaFixture();
    const { sessionId, agentId, conversationId } = seedSession(t.db, t.ids);
    upgrade();
    exec(task('tsk_1', 1, ',assignee_agent_id', `,'${agentId}'`));
    exec(automation('aut_1', 'workspace', ',run_conversation_id', `,'${conversationId}'`));
    exec(`insert into runs(id,session_id,conversation_id,agent_id,trigger,initiating_principal,queue_ord,runtime,
        model_id,provider_connection_id,effort,permission_mode,root_run_id,queued_at,updated_at)
      values('run_1','${sessionId}','${conversationId}','${agentId}','task','local-desktop',1,'native','m','p','medium','ask','run_1',1,1);
      insert into task_runs(run_id,task_id,agent_id,conversation_id,started_by,started_at)
        values('run_1','tsk_1','${agentId}','${conversationId}','local-desktop',1);
      insert into task_conversations values('tsk_1','${agentId}','${conversationId}');
      update conversations set task_id='tsk_1', automation_id='aut_1';
      ${occurrence('arn_1', ',run_id,session_id', `,'run_1','${sessionId}'`)}`);
    exec("delete from automations where id='aut_1'");
    expect(scalar('select automation_id from conversations')).toBeNull();
    exec(automation('aut_1', 'workspace', ',agent_id', `,'${agentId}'`));
    exec(occurrence('arn_2', ',run_id', ",'run_1'"));
    exec(`delete from conversations where id='${conversationId}'`);
    expect(scalar('select count(*) from task_runs')).toBe(0);
    expect(scalar('select count(*) from task_conversations')).toBe(0);
    expect(scalar("select run_id from automation_runs where id='arn_2'")).toBeNull();
    exec(`delete from agents where id='${agentId}'`);
    expect(scalar('select assignee_agent_id from tasks')).toBeNull();
    expect(scalar('select agent_id from automations')).toBeNull();
    expect(t.db.conn.pragma('foreign_key_check')).toEqual([]);
  });

  it('L19 §2.1: gives a lead row to channels made since the membership table appeared', () => {
    const { t, upgrade, exec, scalar } = schemaFixture();
    const { agentId, conversationId } = seedSession(t.db, t.ids);
    exec("update conversations set kind='channel'");
    expect(scalar('select count(*) from conversation_members')).toBe(0);
    upgrade();
    expect(t.db.conn.prepare('select * from conversation_members').all()).toMatchObject([
      { conversation_id: conversationId, agent_id: agentId, role: 'lead', joined_by: 'system' },
    ]);
  });
});
