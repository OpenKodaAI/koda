import { describe, expect, it } from 'vitest';
import { seedSession, seedToolRun } from '../testing';
import { additions, old, repo, schemaFixture, tree } from './m6-schema-fixture';

describe('M5 to M6 schema', () => {
  it('L02 AC 5: M6 retains existing CLI receipts while adding native file ownership', () => {
    const { upgrade, exec, scalar } = schemaFixture();
    upgrade([...old, ...additions.slice(0, 13)]);
    exec("insert into cli_attachment_copies values('/copy','/root','trusted')");
    expect(upgrade().applied).toEqual(['20261224001300_native_tool_files']);
    expect(scalar('select proof from cli_attachment_copies')).toBe('trusted');
    expect(scalar('select count(*) from native_tool_files')).toBe(0);
    expect(upgrade().applied).toEqual([]);
  });

  it('L14 §5: crash recovery records a single sealed copy per directory', () => {
    const { t, upgrade, scalar } = schemaFixture();
    upgrade([...old, ...additions.slice(0, 12)]);
    expect(upgrade().applied).toEqual([
      '20261224001200_cli_copies',
      '20261224001300_native_tool_files',
    ]);
    const put = t.db.conn.prepare(
      "insert into cli_attachment_copies values('/fixture/copy','/fixture',?)",
    );
    expect(() => put.run(null)).toThrow(/NOT NULL/);
    expect(() => put.run('')).toThrow(/CHECK/);
    put.run('bound');
    expect(() => put.run('other')).toThrow(/UNIQUE/);
    expect(upgrade().applied).toEqual([]);
    expect(scalar('select proof from cli_attachment_copies')).toBe('bound');
  });

  it('L05 AC 23: only the recorded leader joins an existing channel on upgrade', () => {
    const { t, upgrade, exec, scalar } = schemaFixture();
    upgrade([...old, ...additions.slice(0, 11)]);
    const { agentId } = seedSession(t.db, t.ids);
    t.db.conn
      .prepare(
        `insert into conversations(id,kind,title,lead_agent_id,created_at,updated_at)
      values('channel','channel','Project',?,5,7)`,
      )
      .run(agentId);
    expect(upgrade().applied).toEqual([
      '20261224001100_channel_members',
      '20261224001200_cli_copies',
      '20261224001300_native_tool_files',
    ]);
    expect(t.db.conn.prepare('select * from conversation_members').all()).toEqual([
      {
        conversation_id: 'channel',
        agent_id: agentId,
        role: 'lead',
        joined_at: 5,
        joined_via: 'created',
        joined_by: 'system',
        position: 0,
      },
    ]);
    exec(`insert into agents(id,name,name_key,role,mascot_seed,mascot_shape,mascot_hue,output_dir,sort_key,created_at,updated_at)
      values('two','Two','two','role','s','bean','fog','/output',2,0,0)`);
    const insert = t.db.conn.prepare(
      "insert into conversation_members values('channel','two',?,6,?,'local-desktop',?)",
    );
    expect(() => insert.run('lead', 'created', 1)).toThrow(/UNIQUE/);
    expect(() => insert.run('member', 'added', -1)).toThrow(/CHECK/);
    expect(() => insert.run('member', 'inferred', 1)).toThrow(/CHECK/);
    insert.run('member', 'mention', 1);
    expect(() => insert.run('member', 'added', 1)).toThrow(/UNIQUE/);
    exec("delete from agents where id='two'");
    expect(scalar('select count(*) from conversation_members')).toBe(1);
    exec("delete from conversations where id='channel'");
    expect(scalar('select count(*) from conversation_members')).toBe(0);
    expect(t.db.conn.pragma('foreign_key_check')).toEqual([]);
  });

  it('L12 §5.6: old observations and lease counts never turn into signed ownership on upgrade', () => {
    const { t, upgrade, exec, scalar } = schemaFixture();
    upgrade([...old, ...additions.slice(0, 10)]);
    exec(`insert into skills(id,name,scope,source,created_at,updated_at) values ('s','skill','global','custom',1,1);
     insert into skill_materializations values ('/root','s','/dir',1,lower(hex(zeroblob(32))),2,0);
     insert into skill_external_edits values ('/root','s','/dir',lower(hex(zeroblob(32))),1,2);`);
    expect(upgrade().applied).toEqual([
      '20261224001000_skill_proofs',
      '20261224001100_channel_members',
      '20261224001200_cli_copies',
      '20261224001300_native_tool_files',
    ]);
    expect(scalar('select ref_count from skill_materializations')).toBe(2);
    for (const table of ['skill_materializations', 'skill_external_edits']) {
      expect(scalar(`select proof from ${table}`)).toBeNull();
      exec(`update ${table} set proof='signed'`);
      expect(scalar(`select proof from ${table}`)).toBe('signed');
      expect(() => exec(`update ${table} set proof=zeroblob(32)`)).toThrow();
    }
    expect(upgrade().applied).toEqual([]);
    expect(t.db.conn.pragma('foreign_key_check')).toEqual([]);
  });

  it('L20 §§5.9, 5.11: code purposes preserve existing calls and require a plan run', () => {
    const { t, upgrade, exec, scalar } = schemaFixture();
    upgrade([...old, ...additions.slice(0, 9)]);
    seedToolRun(t);
    expect(upgrade().applied).toEqual([
      '20261224000900_code_purpose',
      '20261224001000_skill_proofs',
      '20261224001100_channel_members',
      '20261224001200_cli_copies',
      '20261224001300_native_tool_files',
    ]);
    expect(scalar('select code_purpose from runs')).toBeNull();
    exec("update runs set permission_mode='ask'");
    expect(() => exec("update runs set code_purpose='review'")).toThrow(/CHECK/);
    exec("update runs set permission_mode='plan',code_purpose='review'");
    expect(() => exec("update runs set permission_mode='full-access'")).toThrow(/CHECK/);
    expect(() => exec("update runs set code_purpose='probe'")).toThrow(/CHECK/);
    expect(t.db.conn.pragma('foreign_key_check')).toEqual([]);
  });

  it('L20 AC 25: preserve approved hashes and reject malformed comparison records', () => {
    const { upgrade, exec, scalar } = schemaFixture();
    upgrade([...old, ...additions.slice(0, 8)]);
    exec(repo + 'update repos set git_config_hash=lower(hex(zeroblob(32)))');
    expect(upgrade().applied).toEqual([
      '20261224000800_code_review',
      '20261224000900_code_purpose',
      '20261224001000_skill_proofs',
      '20261224001100_channel_members',
      '20261224001200_cli_copies',
      '20261224001300_native_tool_files',
    ]);
    expect(scalar('select git_config_hash from repos')).toBe('0'.repeat(64));
    expect(scalar('select git_review from repos')).toBeNull();
    for (const value of ['{}', 'bad', 'null'])
      expect(() => exec("update repos set git_review='" + value + "'")).toThrow();
  });
  it('preserves a populated M6 checkout and an old checkpoint when adding individual retention', () => {
    const { t, upgrade, exec, scalar } = schemaFixture();
    upgrade([...old, ...additions.slice(0, 6)]);
    exec(repo);
    t.db.conn.prepare(tree).run('side', 'side', 'ref', 0, null);
    const { runId, sessionId } = seedToolRun(t);
    t.db.conn
      .prepare(
        `insert into checkpoints(id,session_id,run_id,kind,worktree_id,ref,tree_sha,status,created_at) values('start',?,?,'git','side','refs/koda/checkpoints/ses_1/a',?,'ok',0)`,
      )
      .run(sessionId, runId, 'a'.repeat(40));
    expect(upgrade().applied).toEqual([
      '20261224000600_code_retention',
      '20261224000700_runtime_authority',
      '20261224000800_code_review',
      '20261224000900_code_purpose',
      '20261224001000_skill_proofs',
      '20261224001100_channel_members',
      '20261224001200_cli_copies',
      '20261224001300_native_tool_files',
    ]);
    expect(
      t.db.conn.prepare('select keep_after_merge,cleanup_resumed_at from worktrees').get(),
    ).toEqual({ keep_after_merge: 0, cleanup_resumed_at: null });
    expect(scalar('select end_ref from checkpoints')).toBeNull();
    expect(scalar('select tree_sha from checkpoints')).toBe('a'.repeat(40));
    expect(() => exec('update worktrees set keep_after_merge=2')).toThrow(/CHECK/);
    exec('update worktrees set keep_after_merge=1');
    expect(scalar('select keep_after_merge from worktrees')).toBe(1);
    expect(t.db.conn.pragma('foreign_key_check')).toEqual([]);
  });
});
