import { existsSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { seedSession, seedToolRun } from '../testing';
import { additions, login, old, provider, repo, schemaFixture, tree } from './m6-schema-fixture';

describe('M5 to M6 schema', () => {
  it('L04 §2.2 / L05 §2.6: preserve the local login and isolate each host and runtime', () => {
    const { t, upgrade, exec, scalar } = schemaFixture();
    upgrade([...old, ...additions.slice(0, 7)]);
    exec(provider);
    t.db.conn.prepare(login).run('local', 'Mac', null);
    expect(upgrade().applied).toEqual([
      '20261224000700_runtime_authority',
      '20261224000800_code_review',
      '20261224000900_code_purpose',
      '20261224001000_skill_proofs',
      '20261224001100_channel_members',
      '20261224001200_cli_copies',
      '20261224001300_native_tool_files',
    ]);
    expect(scalar("select host_id from provider_credentials where id='local'")).toBeNull();
    expect(() => t.db.conn.prepare(login).run('second', 'Local', null)).toThrow(/unique/i);
    const remote = t.db.conn.prepare(
      `insert into provider_credentials(id,connection_id,label,kind,runtime,host_id,created_at,updated_at) values(?, 'p', ?, 'cli','codex',?,0,0)`,
    );
    expect(remote.run('a', 'A', 'hst_a').changes).toBe(1);
    expect(remote.run('b', 'B', 'hst_b').changes).toBe(1);
    expect(() => remote.run('other', 'new', 'hst_a')).toThrow(/unique/i);
    expect(() => remote.run('alias', 'alias', 'hst_local')).toThrow(/check/i);
    expect(() => remote.run('invalid', 'invalid', '')).toThrow(/check/i);
    expect(() =>
      exec("insert into runtime_authorizations(id,digest) values ('path','short')"),
    ).toThrow(/check/i);
    expect(t.db.conn.pragma('foreign_key_check')).toEqual([]);
  });
  it('upgrades a populated workspace exactly once, backs up and keeps every table strict', () => {
    const { t, upgrade, exec, scalar } = schemaFixture();
    const { sessionId } = seedSession(t.db, t.ids);
    exec(provider);
    expect(additions).toHaveLength(14);
    const tables = t.db.conn.prepare<[], { name: string; strict: number }>(
      "select name, strict from pragma_table_list where schema='main' and type='table'",
    );
    const before = new Set(tables.all().map((row) => row.name));
    const result = upgrade();
    expect(result.applied).toEqual(additions.map((m) => m.id));
    expect(result.backupPath && existsSync(result.backupPath)).toBe(true);
    expect(upgrade()).toMatchObject({ applied: [], backupPath: null });
    expect(scalar('select id from sessions')).toBe(sessionId);
    expect(scalar('select name from provider_connections')).toBe('Test ACP');
    expect(scalar('select worktree_id from conversations')).toBeNull();
    const created = tables.all().filter((row) => !before.has(row.name));
    expect(created.map((row) => row.name).sort()).toEqual(
      [
        'runtime_installs',
        'runtime_authorizations',
        'acp_agents',
        'runtime_disclosures',
        'runtime_full_access_acks',
        'runtime_sessions',
        'git_profiles',
        'repos',
        'worktrees',
        'review_notes',
        'pipeline_explanations',
        'koda_pulls',
        'forge_objects',
        'forge_sync',
        'terminals',
        'integration_postgres',
        'conversation_members',
        'cli_attachment_copies',
        'native_tool_files',
      ].sort(),
    );
    for (const { name, strict } of created) expect(strict, name).toBe(1);
    expect(t.db.conn.pragma('foreign_key_check')).toEqual([]);
  });

  it('rolls the failing step back on collision without selecting or removing a login', () => {
    const { t, upgrade, exec, scalar } = schemaFixture();
    exec(provider);
    const insert = t.db.conn.prepare(login);
    insert.run('c1', 'A', null);
    insert.run('c2', 'B', null);
    expect(() => upgrade()).toThrow();
    expect(scalar('select count(*) from provider_credentials')).toBe(2);
    expect(scalar("select count(*) from sqlite_schema where name='runtime_sessions'")).toBe(0);
    exec("update provider_credentials set config_dir='/isolated' where id='c2'");
    upgrade();
    expect(() => insert.run('c3', 'C', null)).toThrow(/unique/i);
    expect(insert.run('c3', 'C', '/isolated2').changes).toBe(1);
    expect(t.db.conn.pragma('foreign_key_check')).toEqual([]);
  });

  it('L05 §2.3: keeps a runtime per session and agent and loses the thread on credential removal', () => {
    const { t, upgrade, exec, scalar } = schemaFixture();
    const { sessionId, agentId } = seedSession(t.db, t.ids);
    exec("update conversations set kind='channel'");
    const other = seedToolRun(t);
    upgrade();
    exec(provider);
    t.db.conn.prepare(login).run('c', 'Login', null);
    const add = t.db.conn.prepare(`insert into runtime_sessions
       (session_id,agent_id,runtime,cwd,credential_id,permission_mode,guarantee_level,state,external_id,resumable,created_at,updated_at)
       values(?,?,?,'/project',?,'ask','partial','live',?,1,1,1)`);
    add.run(sessionId, agentId, 'codex', 'c', 'thread');
    add.run(sessionId, other.agentId, 'acp', null, 'another');
    expect(() => add.run(sessionId, agentId, 'native', null, null)).toThrow(/unique/i);
    expect(() => add.run('missing', agentId, 'native', null, null)).toThrow(/foreign key/i);
    exec("delete from provider_credentials where id='c'");
    expect(
      t.db.conn.prepare('select * from runtime_sessions where agent_id=?').get(agentId),
    ).toMatchObject({
      state: 'lost',
      resumable: 0,
      external_id: null,
      credential_id: null,
    });
    expect(
      t.db.conn.prepare("select state,external_id from runtime_sessions where runtime='acp'").get(),
    ).toEqual({ state: 'live', external_id: 'another' });
    t.db.conn.prepare('delete from sessions where id=?').run(sessionId);
    expect(scalar('select count(*) from runtime_sessions')).toBe(0);
  });

  it('binds PostgreSQL transport policy to one account and clears it on deletion', () => {
    const { t, upgrade, exec, scalar } = schemaFixture();
    upgrade();
    exec(`insert into integration_accounts(id,integration_id,external_id,name,handle,auth_method,connected_at)
    values('a','postgres','server','DB','reader','connection-string',1)`);
    const policy = t.db.conn.prepare(
      `insert into integration_postgres(account_id,secret_ref,host,port,tls,timeout_seconds) values(?,'secret://sec_test','db.test',5432,?,?)`,
    );
    expect(() => policy.run('missing', 'verify-full', 30)).toThrow(/foreign key/i);
    expect(() => policy.run('a', 'other', 30)).toThrow(/CHECK/);
    for (const seconds of [0, 301])
      expect(() => policy.run('a', 'verify-full', seconds)).toThrow(/CHECK/);
    policy.run('a', 'verify-full', 300);
    expect(scalar('select role_can_write from integration_postgres')).toBeNull();
    expect(scalar('select mac from integration_postgres')).toBe('unsigned');
    exec('delete from integration_accounts');
    expect(scalar('select count(*) from integration_postgres')).toBe(0);
  });
  it('checks disclosure, install features, trust and acknowledgement inputs', () => {
    const { t, upgrade, exec, scalar } = schemaFixture();
    upgrade();
    exec(provider);
    expect(() =>
      exec(
        "insert into runtime_installs(host_id,kind,platform,features_json,detected_at) values ('hst_local','codex','linux-x64','[]',0)",
      ),
    ).toThrow(/CHECK/);
    expect(() =>
      exec(
        "insert into acp_agents(id,connection_id,name,command,env_json,created_at) values('a','p','ACP','/test','{}',0)",
      ),
    ).toThrow(/CHECK/);
    expect(() => exec("insert into runtime_disclosures values('native',1,1)")).toThrow(/CHECK/);
    const ack = t.db.conn.prepare(`insert into runtime_full_access_acks
      (id,runtime,target_key,rows_json,ack_version,accepted_at,accepted_by)
      values ('a','copilot',?,?,1,0,?)`);
    expect(() => ack.run('local', '[]', 'device')).toThrow(/CHECK/);
    expect(() => ack.run('local', '{}', 'local-desktop')).toThrow(/CHECK/);
    expect(() => ack.run('elsewhere', '[]', 'local-desktop')).toThrow(/CHECK/);
    ack.run('local', '[]', 'local-desktop');
    expect(scalar('select mac from runtime_full_access_acks')).toBe('unsigned');
  });

  it('keeps default profiles unique, validates origins and accepts both Git object lengths', () => {
    const { t, upgrade, exec, scalar } = schemaFixture();
    upgrade();
    const profile = t.db.conn.prepare(`insert into git_profiles
      (id,label,provider,author_name,author_email,is_default,created_at,updated_at) values(?,?,'local','A','a@test.invalid',?,0,0)`);
    profile.run('a', 'Main', 1);
    expect(() => profile.run('b', 'MAIN', 0)).toThrow(/unique/i);
    expect(() => profile.run('b', 'Other', 1)).toThrow(/unique/i);
    exec(repo);
    expect(() => exec(repo.replace("'r'", "'s'"))).toThrow(/unique/i);
    exec("update repos set git_profile_id='a'; delete from git_profiles");
    expect(scalar('select git_profile_id from repos')).toBeNull();
    const add = t.db.conn.prepare(tree);
    add.run('main', 'main', 'primary', 1, 'a'.repeat(64));
    expect(() => add.run('b', 'other', 'primary', 1, null)).toThrow(/unique/i);
    for (const bad of ['Upper', 'a/b', '-no', 'x'.repeat(65)])
      expect(() => add.run('b', bad, 'ref', 0, null)).toThrow(/CHECK/);
    for (const oid of ['a'.repeat(41), 'g'.repeat(40)])
      expect(() => add.run('b', 'other', 'ref', 0, oid)).toThrow(/CHECK/);
    expect(() => add.run('b', 'other', 'pull', 0, null)).toThrow(/CHECK/);
    add.run('b', 'other', 'ref', 0, 'b'.repeat(40));
    expect(scalar('select count(*) from worktrees')).toBe(2);
  });

  it('retains conversations, terminal history and pull authorship when a worktree disappears', () => {
    const { t, upgrade, exec, scalar } = schemaFixture();
    seedSession(t.db, t.ids);
    upgrade();
    exec(repo);
    t.db.conn.prepare(tree).run('w', 'topic', 'ref', 0, null);
    exec(`update conversations set kind='session',worktree_id='w';
    insert into terminals (id,repo_id,worktree_id,title,cwd,shell,kind,state,cols,rows,created_at)
      values ('t','r','w','sh','/project','sh','user','exited',80,24,0);
    insert into koda_pulls(repo_id,number,branch,worktree_id,created_at) values ('r',3,'topic','w',0);
    insert into forge_objects(repo_id,kind,key,sort_at,payload_json,fetched_at) values('r','pull','3',0,'{}',0);
    delete from worktrees; delete from forge_objects;`);
    for (const table of ['conversations', 'terminals'])
      expect(scalar('select worktree_id from ' + table)).toBeNull();
    expect(scalar('select worktree_id from koda_pulls')).toBe('w');
    const explain =
      "insert into pipeline_explanations(id,repo_id,pipeline_id,state,created_at) values('e','r','ci','running',0)";
    exec(explain);
    expect(() => exec(explain.replace("'e'", "'e2'"))).toThrow(/unique/i);
    expect(() => exec("update terminals set kind='signin', scrollback_blob_id='b'")).toThrow(
      /CHECK/,
    );
    exec('delete from repos');
    expect(scalar('select count(*) from koda_pulls')).toBe(0);
    expect(scalar('select repo_id from terminals')).toBeNull();
    expect(t.db.conn.pragma('foreign_key_check')).toEqual([]);
  });
});
