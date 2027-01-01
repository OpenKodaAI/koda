import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { migratedTestDb, type MigratedTestDb } from '../testing';
import { runMigrations } from '../migrate';
import { MIGRATIONS } from '.';

/** The M3 schema (m3-work-breakdown §2.4; L06 §2, L07 §2, L08 §2, L09 §2, L03 §2, L25 §2.4). */

const M3_FIRST = '20261221000000_engine_sessions';
const M3_IDS = MIGRATIONS.map((m) => m.id)
  .filter((id) => id >= M3_FIRST && id < '20261222')
  .sort();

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

describe('M3 schema', () => {
  it('registers the thirteen M3 migrations', () => {
    expect(M3_IDS).toEqual([
      '20261221000000_engine_sessions',
      '20261221000100_engine_processes',
      '20261221000200_context_init',
      '20261221000300_tools_init',
      '20261221000400_guardrails_init',
      '20261221000500_row_mac',
      '20261221000600_needs_you',
      '20261221000700_providers_row_mac',
      '20261221000800_engine_step_blocks',
      '20261221000900_context_sent_results',
      '20261221001100_tools_sealed_args',
      '20261221001200_guardrails_quarantine',
      '20261221001300_guardrails_retries',
    ]);
  });

  it('L06 AC 64: the retry marker can only name a run and cascades on deletion', () => {
    expect(columns('approval_retry_waits')).toEqual(['run_id']);
    expect(sqlOf('approval_retry_waits')).toMatch(/STRICT$/);
    expect(t.db.conn.pragma('foreign_key_list(approval_retry_waits)')).toMatchObject([
      { from: 'run_id', table: 'runs', on_delete: 'CASCADE' },
    ]);
    expect(() =>
      t.db.conn.prepare("insert into approval_retry_waits values ('missing')").run(),
    ).toThrow(/FOREIGN KEY/);
  });

  it('L09 AC 45: a command and its observed files survive restart independently of a run', () => {
    const { conn } = t.db;
    for (const name of ['sandbox_commands', 'sandbox_instruction_files']) {
      expect(sqlOf(name)).toMatch(/STRICT$/);
    }
    const insert = conn.prepare(
      "insert into sandbox_commands(id,run_id,step_id,roots,started_at) values('q','run_a','stp_a',?,1)",
    );
    expect(() => insert.run('{}')).toThrow(/CHECK/);
    insert.run('["/work"]');
    expect(
      conn
        .prepare(
          "select scan_complete, git_before, instruction_before from sandbox_commands where id = 'q'",
        )
        .get(),
    ).toEqual({ scan_complete: 0, git_before: '[]', instruction_before: '[]' });
    const file = conn.prepare(
      'insert into sandbox_instruction_files(command_id,path,fingerprint) values(?,?,?)',
    );
    expect(() => file.run('missing', 'p', 'f')).toThrow(/FOREIGN KEY/);
    file.run('q', 'p', 'f');
    expect(() => file.run('q', 'p', 'g')).toThrow(/UNIQUE/);
    expect(indexes('sandbox_instruction_files')).toEqual([
      'sandbox_instruction_identity',
      'sandbox_instruction_path',
    ]);
    expect(() => conn.prepare("delete from sandbox_commands where id = 'q'").run()).toThrow(
      /FOREIGN KEY/,
    );
  });

  it('adv-m3 round 2 tools N7: tool_call_sealed_args (STRICT, cascades with the call)', () => {
    expect(sqlOf('tool_call_sealed_args')).toMatch(/STRICT$/);
    expect(sqlOf('tool_call_sealed_args')).toMatch(
      /REFERENCES tool_calls \(step_id\) ON DELETE CASCADE/,
    );
  });

  it('adv-m3 renderer #5, #6: steps.blocks_end and context_sent_results (STRICT, cascades with the step)', () => {
    expect(columns('steps')).toContain('blocks_end');
    expect(sqlOf('context_sent_results')).toMatch(/STRICT$/);
  });

  it('R102: model_defaults and provider_credentials carry a row MAC, unsigned by default', () => {
    expect(columns('model_defaults')).toContain('mac');
    expect(columns('provider_credentials')).toContain('mac');
    expect(t.db.conn.prepare('select mac from model_defaults where id = 1').pluck().get()).toBe(
      'unsigned',
    );
    expect(sqlOf('model_defaults')).toMatch(/STRICT$/);
    expect(sqlOf('provider_credentials')).toMatch(/STRICT$/);
  });

  it('adds the R98 columns M1 left out', () => {
    expect(columns('conversations')).toEqual(
      expect.arrayContaining(['active_session_id', 'external_thread_key']),
    );
    expect(columns('secure_forms')).toContain('run_id');
    expect(columns('settings')).toContain('mac');
    expect(sqlOf('conversations_external_thread_key')).toMatch(
      /^CREATE UNIQUE INDEX .* WHERE external_thread_key IS NOT NULL/s,
    );
    for (const later of ['task_id', 'automation_id', 'worktree_id', 'host_id'])
      expect(columns('conversations')).not.toContain(later);
  });

  it('keys the session log by (session_id, seq) WITHOUT ROWID', () => {
    expect(sqlOf('session_events')).toMatch(
      /PRIMARY KEY \(session_id, seq\)\n\) STRICT, WITHOUT ROWID$/,
    );
    expect(indexes('session_events')).toEqual(['session_events_message', 'session_events_run']);
    expect(columns('projections')).toEqual(['name', 'version', 'updated_at']);
  });

  it('declares the L06 indexes on runs, steps, messages and processes', () => {
    expect(indexes('runs')).toEqual(
      expect.arrayContaining([
        'runs_agent_status',
        'runs_session_queue',
        'runs_root',
        'runs_active',
      ]),
    );
    expect(sqlOf('runs_active')).toMatch(/WHERE status IN/);
    expect(indexes('steps')).toEqual(['steps_open', 'steps_run_ord', 'steps_session']);
    expect(indexes('messages')).toEqual(
      expect.arrayContaining([
        'messages_conversation_ord',
        'messages_session_seq',
        'messages_run',
        'messages_reply_to',
      ]),
    );
    expect(sqlOf('processes_live')).toMatch(/\(boot_id\) WHERE ended_at IS NULL/);
  });

  it('leaves out what targets a later milestone (R98 b)', () => {
    expect(columns('steps')).not.toContain('origin');
    const names = t.db.conn
      .prepare("select name from sqlite_schema where type = 'table'")
      .pluck()
      .all() as string[];
    for (const later of [
      'compactions',
      'context_prunes',
      'message_attachments',
      'runtime_sessions',
    ])
      expect(names).not.toContain(later);
    expect(columns('approvals')).not.toContain('retry_grant_json');
  });

  it('gives tool_definitions a MAC column defaulting to unsigned and a tool-search index', () => {
    expect(columns('tool_definitions')).toEqual(
      expect.arrayContaining(['classes_override', 'enabled', 'deferred_override', 'mac']),
    );
    t.db.conn
      .prepare(
        `insert into tool_definitions (name, origin, group_key, description, input_schema, classes,
           timeout_ms, timeout_max_ms, definition_hash, token_estimate, updated_at)
         values ('web_fetch', 'native', 'web', 'Fetch a page', '{}', '["network"]', 1, 1, ?, 1, 0)`,
      )
      .run('a'.repeat(64));
    expect(t.db.conn.prepare('select mac from tool_definitions').pluck().get()).toBe('unsigned');
    const hit = "select name from tool_definitions_fts where tool_definitions_fts match 'page'";
    expect(t.db.conn.prepare(hit).pluck().all()).toEqual(['web_fetch']);
    t.db.conn.prepare("update tool_definitions set description = 'Download a URL'").run();
    expect(t.db.conn.prepare(hit).pluck().all()).toEqual([]);
    t.db.conn.prepare('delete from tool_definitions').run();
    expect(t.db.conn.prepare('select count(*) from tool_definitions_fts').pluck().get()).toBe(0);
  });

  it('seeds the run and agent-day budgets of L09 §5.13', () => {
    const rows = t.db.conn
      .prepare(
        'select scope, agent_id, limit_micro_usd, limit_tokens, basis, enabled, mac from budgets order by scope',
      )
      .all();
    expect(rows).toEqual([
      {
        scope: 'agent-day',
        agent_id: null,
        limit_micro_usd: 25_000_000,
        limit_tokens: null,
        basis: 'billable',
        enabled: 1,
        mac: 'unsigned',
      },
      {
        scope: 'run',
        agent_id: null,
        limit_micro_usd: 5_000_000,
        limit_tokens: 2_000_000,
        basis: 'equivalent',
        enabled: 1,
        mac: 'unsigned',
      },
    ]);
  });

  it('seeds the default egress lists of L09 §5.11', () => {
    const list = (cls: string) =>
      t.db.conn
        .prepare(
          "select host from egress_hosts where class = ? and source = 'default' and scope = 'global' order by host",
        )
        .pluck()
        .all(cls);
    expect(list('fetch-only')).toEqual(
      [
        'pypi.org',
        'files.pythonhosted.org',
        'static.crates.io',
        'index.crates.io',
        'repo.maven.apache.org',
        'codeload.github.com',
        'objects.githubusercontent.com',
      ].sort(),
    );
    expect(list('write-capable')).toEqual(
      [
        'registry.npmjs.org',
        'registry.yarnpkg.com',
        'crates.io',
        'rubygems.org',
        'github.com',
        'gitlab.com',
        'proxy.golang.org',
        'sum.golang.org',
      ].sort(),
    );
  });

  it('seeds one guardrail_state row and no unsandboxed_targets row', () => {
    expect(t.db.conn.prepare('select * from guardrail_state').all()).toEqual([
      {
        id: 1,
        kill_engaged: 0,
        engaged_at: null,
        engaged_by: null,
        epoch: 0,
        row_versions: '{}',
        review_pending: 0,
        mac: 'unsigned',
      },
    ]);
    expect(t.db.conn.prepare('select count(*) from unsandboxed_targets').pluck().get()).toBe(0);
  });
});

describe('M2 → M3 upgrade', () => {
  it('applies all M3 migrations on an M2 database and keeps its rows', () => {
    t.close();
    t = migratedTestDb({ migrations: MIGRATIONS.filter((m) => m.id < M3_FIRST) });
    t.db.write(() => {
      t.db.conn
        .prepare(
          "insert into settings (key, value, updated_at, updated_by) values ('guardrails.limits.identicalCalls', '3', 0, 'local-desktop')",
        )
        .run();
      t.db.conn
        .prepare(
          `insert into agents (id, name, name_key, role, mascot_seed, mascot_shape, mascot_hue, output_dir, sort_key, created_at, updated_at)
           values ('agt_1', 'Ada', 'ada', 'Writer', 's', 'bean', 'fog', '/out', 1, 0, 0)`,
        )
        .run();
      t.db.conn
        .prepare(
          "insert into conversations (id, kind, title, lead_agent_id, created_at, updated_at) values ('cnv_1', 'dm', 'Ada', 'agt_1', 0, 0)",
        )
        .run();
    });
    const result = runMigrations(t.db, {
      migrations: MIGRATIONS.filter((m) => m.id < '20261222'),
      appVersion: 'test',
      clock: t.clock,
      logger: t.logger,
      backupDir: t.dir,
      dbFile: t.file,
    });
    expect(result.applied).toEqual(M3_IDS);
    expect(t.db.conn.prepare('select mac from settings').pluck().get()).toBe('unsigned');
    expect(
      t.db.conn.prepare('select active_session_id, external_thread_key from conversations').get(),
    ).toEqual({ active_session_id: null, external_thread_key: null });
    expect(t.db.conn.pragma('foreign_key_check')).toEqual([]);
  });
});
