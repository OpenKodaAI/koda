import { expect, it, onTestFinished } from 'vitest';
import { runMigrations } from '../migrate';
import { migratedTestDb } from '../testing';
import { MIGRATIONS } from '.';

const old = MIGRATIONS.filter((migration) => migration.id < '20261231');
const additions = MIGRATIONS.filter((migration) => migration.id.startsWith('20261231'));

const base = `insert into agents(id,name,name_key,role,mascot_seed,mascot_shape,mascot_hue,output_dir,sort_key,created_at,updated_at)
    values('agt_1','Ada','ada','Writer','s','bean','fog','/out',1,0,0);
  insert into conversations(id,kind,title,updated_at,created_at) values('cnv_1','dm','T',0,0);
  insert into sessions(id,conversation_id,opened_reason,seed,created_at) values('ses_1','cnv_1','new','empty',0);
  insert into provider_connections(id,brand,name,created_at,updated_at) values('prv_1','openai','A',1,1);
  insert into runs(id,session_id,conversation_id,agent_id,trigger,initiating_principal,queue_ord,runtime,model_id,provider_connection_id,effort,permission_mode,root_run_id,queued_at,updated_at) values
    ('run_1','ses_1','cnv_1','agt_1','user','local-desktop',1,'native','prv_1:m','prv_1','medium','ask','run_1',0,0),
    ('run_2','ses_1','cnv_1','agt_1','user','local-desktop',2,'native','prv_1:m','prv_1','medium','ask','run_2',0,0);
  insert into approvals(id,kind,blocking,run_id,session_id,conversation_id,reason_codes,details,options,requested_at)
    values('apr_1','tool',1,'run_1','ses_1','cnv_1','[]','[]','["allow-once","deny"]',0);
  insert into automations(id,owner_kind,name,prompt,trigger_kind,cron,tz,overlap,created_at,updated_at)
    values('aut_1','workspace','Daily','Go','schedule','0 9 * * *','UTC','skip',0,0);`;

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

type Row = Record<string, string>;
const insert = (table: string, row: Row) =>
  `insert into ${table}(${Object.keys(row).join()}) values(${Object.values(row).join()})`;

let serial = 0;
const host = (id: string, extra: Row = {}) =>
  insert('hosts', {
    id: `'${id}'`,
    name: `'${id}'`,
    kind: "'ssh'",
    address: "'mini.test'",
    namespace: `'01J${String((serial += 1)).padStart(23, '0')}'`,
    created_at: '0',
    updated_at: '0',
    ...extra,
  });
const run = (id: string, extra: Row = {}) =>
  insert('host_runs', {
    run_id: `'${id}'`,
    host_id: "'hst_1'",
    session_id: "'ses_1'",
    root_run_id: `'${id}'`,
    grants_run_id: `'${id}'`,
    run_cap_micro_usd: '1',
    cap_basis: "'billed'",
    created_at: '0',
    ...extra,
  });
const install = (id: string, extra: Row = {}) =>
  insert('host_installs', {
    install_id: `'${id}'`,
    automation_id: "'aut_1'",
    host_id: "'hst_1'",
    rev_wanted: '1',
    resume_after: '0',
    updated_at: '0',
    ...extra,
  });
const device = (id: string, extra: Row = {}) =>
  insert('remote_devices', {
    id: `'${id}'`,
    name: "'Phone'",
    platform: "'ios'",
    public_key: `cast(printf('%032d',${String((serial += 1))}) as blob)`,
    origin: "'http://127.0.0.1:7317'",
    scopes: `'["read"]'`,
    paired_at: '0',
    expires_at: '9',
    ...extra,
  });
const pairing = (id: string, extra: Row = {}) =>
  insert('remote_pairings', {
    id: `'${id}'`,
    token_hash: `cast(printf('%032d',${String((serial += 1))}) as blob)`,
    scopes: `'["read"]'`,
    created_at: '0',
    expires_at: '9',
    ...extra,
  });

function refuses(exec: (sql: string) => void, build: (id: string, extra: Row) => string) {
  return (cases: Record<string, Row>) => {
    for (const [name, extra] of Object.entries(cases))
      expect(() => exec(build('x', extra)), name).toThrow(/check/i);
  };
}

it('M9 to M10: adds 25 tables once, and a host takes its link rows with it', () => {
  const { t, exec, upgrade, count } = schemaFixture();
  expect(upgrade().applied).toEqual(additions.map((m) => m.id));
  expect(upgrade()).toMatchObject({ applied: [], backupPath: null });
  exec(host('hst_1'));
  exec("insert into host_sync(host_id) values('hst_1')");
  exec(run('run_1'));
  exec(
    "insert into host_approvals(approval_id,host_id,run_id,created_at,updated_at) values('apr_1','hst_1','run_1',0,0)",
  );
  exec(install('i1'));
  expect(() => exec("delete from hosts where id='hst_1'"), 'an install holds its host').toThrow(
    /foreign/i,
  );
  exec("update host_installs set desired='removed',desired_reason='user',removed_at=1");
  exec('delete from host_installs');
  exec("delete from hosts where id='hst_1'");
  for (const table of ['host_sync', 'host_runs', 'host_approvals']) expect(count(table)).toBe(0);
  expect(count('runs')).toBe(2);
  expect(t.db.conn.pragma('foreign_key_check')).toEqual([]);
});

it('L24b §2.1: a host row says who it is, and autonomy needs the Core and the statement', () => {
  const { exec, upgrade } = schemaFixture();
  upgrade();
  exec(host('hst_local', { kind: "'local'", address: 'null' }));
  exec(host('hst_1', { address: 'null', ssh_config_alias: "'mini'" }));
  refuses(
    exec,
    host,
  )({
    'a second local host': { kind: "'local'" },
    'an ssh host without an address': { address: 'null' },
    'a jump through itself': { jump_host_id: "'x'" },
    'a short namespace': { namespace: "'01J'" },
    'a namespace with a separator': { namespace: "'01J00000000000000000000/..'" },
    'autonomy without a Core': { autonomy: "'on'", autonomy_ack_version: '1' },
    'autonomy without the statement': { mode: "'remote-core'", autonomy: "'on'" },
    'a device path without autonomy': { autonomy_device_path: '1' },
    'a confirmed key that is not there': { host_key_confirmed_at: '1' },
    'a webhook base in the clear': { autonomy_webhook_base: "'http://mini.test'" },
  });
  exec(host('hst_2', { jump_host_id: "'hst_1'" }));
  expect(() => exec("delete from hosts where id='hst_1'")).toThrow(/foreign/i);
  expect(() => exec(host('hst_3', { name: "'hst_1'" }))).toThrow(/unique/i);
});

it('L24b §2.4: a run of a host is a root of its own, a worker or something the host began', () => {
  const { exec, upgrade } = schemaFixture();
  upgrade();
  exec(host('hst_1'));
  refuses(exec, (_id, extra) => run('run_2', extra))({
    'a root below another root': { root_run_id: "'run_1'" },
    'a root with the grants of another': { grants_run_id: "'run_1'" },
    'a root started by a call': { caller_call_id: "'call_1'" },
    'a sub-agent that waits in the outbox': { kind: "'sub'", root_run_id: "'run_1'" },
    'an end without a time': { state: "'ended'" },
    'a control that is not a stop': { pending_control: "'pause'" },
  });
  exec(run('run_1'));
  const worker = { kind: "'worker'", root_run_id: "'run_1'", caller_call_id: "'call_1'" };
  exec(run('run_2', worker));
  expect(() => exec("update host_runs set caller_call_id='call_1',kind='worker'")).toThrow(
    /unique/i,
  );
});

it('L24b §4.7, §5.32: a copied approval and a delegation say what they hold', () => {
  const { exec, upgrade } = schemaFixture();
  upgrade();
  exec(host('hst_1'));
  const approval = (extra: Row) =>
    insert('host_approvals', {
      approval_id: "'apr_1'",
      host_id: "'hst_1'",
      run_id: "'run_1'",
      created_at: '0',
      updated_at: '0',
      ...extra,
    });
  refuses(exec, (_id, extra) => approval(extra))({
    'an answer on its way that is not there': { state: "'forwarding'" },
    'an answer by nobody': { answer_json: "'{}'", answered_at: '1' },
  });
  exec(
    approval({
      state: "'forwarding'",
      answer_json: `'{"option":"deny"}'`,
      answered_by: "'local-desktop'",
      answered_at: '1',
    }),
  );
  const delegation = (extra: Row) =>
    insert('host_delegations', {
      call_id: "'call_1'",
      host_id: "'hst_1'",
      root_run_id: "'run_1'",
      caller_run_id: "'run_1'",
      state: "'running'",
      created_at: '0',
      ...extra,
    });
  refuses(exec, (_id, extra) => delegation(extra))({
    'a result that is owed and not there': { state: "'result_owed'" },
    'a delivery without a time': { state: "'delivered'", result_json: "'{}'" },
  });
  exec(delegation({}));
  const call = (extra: Row) =>
    insert('host_home_calls', {
      host_id: "'hst_1'",
      call_id: "'call_1'",
      service: "'memory.write'",
      root_run_id: "'run_1'",
      run_id: "'run_1'",
      outcome: "'applied'",
      at: '0',
      ...extra,
    });
  refuses(exec, (_id, extra) => call(extra))({
    'a replay without its number': { replayed: '1' },
    'content of a call that is done': { payload_json: "'{}'" },
  });
  exec(call({}));
  expect(() => exec(call({}))).toThrow(/unique/i);
});

it('L24b §4.8: one side fires an automation, and each wish has its reason', () => {
  const { exec, upgrade } = schemaFixture();
  upgrade();
  exec(host('hst_1'));
  refuses(
    exec,
    install,
  )({
    'a pause without a reason': { desired: "'paused'" },
    'a removal for the reason of a pause': { desired: "'removed'", desired_reason: "'envelope'" },
    'a reason for what is wanted': { desired_reason: "'user'" },
    'an owed removal of what never left': {
      desired: "'removed'",
      desired_reason: "'user'",
      uninstall_owed: '1',
    },
    'an answer to a change that was not made': { generation_acked: '2' },
    'taken over and still wanted': { forced_at: '1' },
  });
  exec(install('i1', { install_sent_at: '1' }));
  expect(() => exec(install('i2'))).toThrow(/unique/i);
  exec("update host_installs set desired='removed',desired_reason='user',uninstall_owed=1");
  exec(install('i2'));
  const vault = (extra: Row) =>
    insert('host_vault_index', {
      host_id: "'hst_1'",
      ref: "'secret://sec_1'",
      kind: "'provider'",
      scope_json: `'["aut_1"]'`,
      state: "'put_owed'",
      ...extra,
    });
  refuses(exec, (_id, extra) => vault(extra))({
    'a value that is there and never went': { state: "'present'" },
  });
  exec(vault({}));
});

it('L24 §2: a device is its key, and one pairing waits at a time', () => {
  const { exec, upgrade, count } = schemaFixture();
  upgrade();
  refuses(
    exec,
    device,
  )({
    'a key of another size': { public_key: 'zeroblob(31)' },
    'revoked without a time': { state: "'revoked'" },
    'a confirmation it cannot give': { confirm_on_device: '1' },
    'half a biometric key': { webauthn_cred_id: 'zeroblob(16)' },
  });
  exec(device('dev_1', { public_key: 'zeroblob(32)' }));
  expect(() => exec(device('dev_2', { public_key: 'zeroblob(32)' }))).toThrow(/unique/i);
  refuses(
    exec,
    pairing,
  )({
    'claimed by nobody': { state: "'claimed'", sas: "'123456'" },
    'claimed without digits': { state: "'claimed'", claimed_public_key: 'zeroblob(32)' },
    'digits that are letters': { sas: "'12345a'" },
    'a device before the approval': { device_id: "'dev_1'" },
    'a device that lives for two years': { expires_in_days: '730' },
  });
  exec(pairing('pai_1'));
  const claim = "state='claimed',claimed_public_key=zeroblob(32),sas='123456'";
  exec(`update remote_pairings set ${claim} where id='pai_1'`);
  expect(() => exec(pairing('pai_2'))).toThrow(/unique/i);
  exec("update remote_pairings set state='expired' where id='pai_1'");
  exec(pairing('pai_2'));
  exec(
    "insert into remote_push_subscriptions(device_id,endpoint,p256dh,auth,created_at) values('dev_1','https://push.test/1',zeroblob(65),zeroblob(16),0)",
  );
  exec("delete from remote_devices where id='dev_1'");
  expect(count('remote_push_subscriptions')).toBe(0);
  const block = (subject: string) => () =>
    exec(
      `insert into remote_blocks(subject,until,reason) values('${subject}',1,'pairing_failures')`,
    );
  block('pairing')();
  expect(block('192.0.2.1')).toThrow(/check/i);
});

it('L24b §2.7: a deferred call has its result when it is stored, and a grant goes with its value', () => {
  const { exec, upgrade, count } = schemaFixture();
  upgrade();
  const call = (extra: Row) =>
    insert('deferred_home_calls', {
      call_id: "'call_1'",
      seq: '1',
      root_run_id: "'run_1'",
      run_id: "'run_1'",
      service: "'memory.write'",
      input_json: "'{}'",
      recorded_at: '0',
      taint_state: "'clean'",
      instruction_source: "'user'",
      unattended: '1',
      chain_depth: '0',
      mode: "'auto'",
      ...extra,
    });
  refuses(exec, (_id, extra) => call(extra))({
    'stored without a result': { state: "'stored'" },
    'a result that is still to come': { result_json: "'{}'" },
  });
  exec(call({}));
  expect(() => exec(call({ call_id: "'call_2'" })), 'one number for each call').toThrow(/unique/i);
  exec(
    `insert into host_vault(ref,kind,key_id,nonce,ciphertext,scope_json,updated_at) values('r','oauth',zeroblob(16),zeroblob(12),zeroblob(16),'[]',0)`,
  );
  exec(
    "insert into host_oauth_grants(ref,grant_id,token_url,client_json) values('r','ihg_1','https://as.test/t','{}')",
  );
  exec("delete from host_vault where ref='r'");
  expect(count('host_oauth_grants')).toBe(0);
});

it('L24b §2.8: an install record is kept when its table is built again, and outlives its automation', () => {
  const at = (id: string) => MIGRATIONS.filter((migration) => migration.id <= id);
  const t = migratedTestDb({ migrations: at('20261231000500_link_runs') });
  onTestFinished(() => t.close());
  const run = (sql: string) => t.db.write(({ conn }) => conn.exec(sql));
  run(base);
  run(host('hst_1'));
  run(install('i1', { install_sent_at: '7', generation: '3', generation_acked: '2' }));
  runMigrations(t.db, {
    ...{ migrations: MIGRATIONS, appVersion: 'test', clock: t.clock, logger: t.logger },
    ...{ backupDir: t.dir, dbFile: t.file },
  });
  expect(t.db.conn.prepare('select * from host_installs').all()).toMatchObject([
    { install_id: 'i1', install_sent_at: 7, generation: 3, generation_acked: 2, facts_json: null },
  ]);
  run(
    "update host_installs set desired='removed',desired_reason='automation_deleted',uninstall_owed=1",
  );
  run("delete from automations where id='aut_1'");
  expect(t.db.conn.prepare('select state from host_installs').all()).toHaveLength(1);
});

it('L24 §2.2: a pairing can have no lifetime, and the ones that are there stay as they are', () => {
  const t = migratedTestDb({
    migrations: MIGRATIONS.filter(({ id }) => id < '20270101000100'),
  });
  onTestFinished(() => t.close());
  const exec = (sql: string) => t.db.write(({ conn }) => void conn.exec(sql));
  exec(pairing('pai_1', { expires_in_days: '7' }));
  exec("update remote_pairings set state='expired' where id='pai_1'");
  const without = { expires_in_days: 'null' };
  expect(() => exec(pairing('pai_2', without))).toThrow(/not null/i);
  runMigrations(t.db, {
    ...{ migrations: [...MIGRATIONS], appVersion: 'test', clock: t.clock, logger: t.logger },
    ...{ backupDir: t.dir, dbFile: t.file },
  });
  exec(pairing('pai_2', without));
  expect(() => exec(pairing('pai_3'))).toThrow(/unique/i);
  expect(
    t.db.conn.prepare('select id, expires_in_days as days, state from remote_pairings').all(),
  ).toEqual([
    { id: 'pai_1', days: 7, state: 'expired' },
    { id: 'pai_2', days: null, state: 'open' },
  ]);
});
