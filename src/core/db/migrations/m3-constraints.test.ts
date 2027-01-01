import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { PERMISSION_MODES } from '@koda/contracts/entities/common';
import {
  AgentInputStateSchema,
  ShellJobStatusSchema,
  ToolGroupSchema,
  ToolOriginSchema,
} from '@koda/contracts/entities/tool';
import {
  APPROVAL_KINDS,
  ApprovalAnswerSchema,
  ApprovalStateSchema,
  ResolutionReasonSchema,
} from '@koda/contracts/entities/approval';
import {
  BudgetBasisSchema,
  BudgetScopeSchema,
  BudgetStateSchema,
  EgressClassSchema,
  EgressScopeSchema,
  RuleEffectSchema,
  RuleSourceSchema,
  RuleStatusSchema,
  TaintStateSchema,
} from '@koda/contracts/entities/guardrails';
import { MessageBranchSchema, MessageStatusSchema } from '@koda/contracts/entities/message';
import { NEEDS_YOU_REASONS } from '@koda/contracts/entities/inbox';
import {
  CheckpointKindSchema,
  CheckpointStatusSchema,
  HOLD_REASONS,
  InstructionSourceSchema,
  ProcessOwnerSchema,
  RunStateSchema,
  RunTriggerSchema,
  STEP_STATUSES,
  SessionReasonSchema,
  SessionSeedSchema,
  StepKindSchema,
  SyncStateSchema,
} from '@koda/contracts/entities/session';
import { migratedTestDb, type MigratedTestDb } from '../testing';

/** M3 constraints: CHECK lists equal the contract enums, CHECKs refuse bad rows, FKs hold. */

let t: MigratedTestDb;
beforeEach(() => {
  t = migratedTestDb();
});
afterEach(() => t.close());

function run(sql: string, params: Record<string, unknown> = {}): void {
  t.db.write(() => t.db.conn.prepare(sql).run(params));
}

function insert(table: string, row: Record<string, unknown>): void {
  const cols = Object.keys(row);
  run(
    `insert into ${table} (${cols.join(', ')}) values (${cols.map((c) => `@${c}`).join(', ')})`,
    row,
  );
}

/** The quoted values of `<column> … CHECK (… <column> IN ( … ))` in a table's DDL. */
function checkList(table: string, column: string): string[] {
  const sql = String(
    t.db.conn.prepare('select sql from sqlite_schema where name = ?').pluck().get(table),
  );
  const re = new RegExp(`\\b${column} IN \\(([^)]*)\\)`);
  const body = re.exec(sql)?.[1];
  if (body === undefined) throw new Error(`no CHECK list for ${table}.${column}`);
  return [...body.matchAll(/'([^']*)'/g)].map((m) => m[1] ?? '').sort();
}

const sorted = (values: readonly string[]) => [...values].sort();

function base(): void {
  run(`insert into agents (id, name, name_key, role, mascot_seed, mascot_shape, mascot_hue, output_dir, sort_key, created_at, updated_at)
       values ('agt_1', 'Ada', 'ada', 'Writer', 's', 'bean', 'fog', '/out', 1, 0, 0)`);
  run(`insert into conversations (id, kind, title, lead_agent_id, created_at, updated_at)
       values ('cnv_1', 'dm', 'Ada', 'agt_1', 0, 0)`);
  insert('sessions', {
    id: 'ses_1',
    conversation_id: 'cnv_1',
    opened_reason: 'new',
    seed: 'empty',
    created_at: 0,
  });
}

function runRow(fields: Record<string, unknown> = {}): void {
  insert('runs', {
    id: 'run_1',
    session_id: 'ses_1',
    conversation_id: 'cnv_1',
    agent_id: 'agt_1',
    trigger: 'user',
    initiating_principal: 'local-desktop',
    queue_ord: 1,
    runtime: 'native',
    model_id: 'prv_1:m',
    provider_connection_id: 'prv_1',
    effort: 'medium',
    permission_mode: 'ask',
    root_run_id: 'run_1',
    queued_at: 0,
    updated_at: 0,
    ...fields,
  });
}

describe('CHECK lists equal the contract enums', () => {
  const cases: [string, string, readonly string[]][] = [
    ['sessions', 'opened_reason', SessionReasonSchema.options],
    ['sessions', 'seed', SessionSeedSchema.options],
    ['sessions', 'sync_state', SyncStateSchema.options],
    ['runs', 'status', RunStateSchema.options],
    ['runs', 'hold_reason', HOLD_REASONS],
    ['runs', 'trigger', RunTriggerSchema.options],
    ['runs', 'instruction_source', InstructionSourceSchema.options],
    ['runs', 'permission_mode', PERMISSION_MODES],
    ['steps', 'kind', StepKindSchema.options],
    ['steps', 'status', STEP_STATUSES],
    ['messages', 'status', MessageStatusSchema.options],
    ['messages', 'branch', MessageBranchSchema.options],
    ['checkpoints', 'kind', CheckpointKindSchema.options],
    ['checkpoints', 'status', CheckpointStatusSchema.options],
    ['processes', 'owner', ProcessOwnerSchema.options],
    ['tool_definitions', 'origin', ToolOriginSchema.options],
    ['tool_definitions', 'group_key', ToolGroupSchema.options],
    ['tool_calls', 'status', STEP_STATUSES],
    ['shell_jobs', 'status', ShellJobStatusSchema.options],
    ['agent_inputs', 'state', AgentInputStateSchema.options],
    ['guardrail_rules', 'effect', RuleEffectSchema.options],
    ['guardrail_rules', 'status', RuleStatusSchema.options],
    ['guardrail_rules', 'source', RuleSourceSchema.options],
    ['approvals', 'kind', APPROVAL_KINDS],
    ['approvals', 'state', ApprovalStateSchema.options],
    // `allow-session` is `allow-once` with `session_grant = 1` (R4585).
    ['approvals', 'answer', ApprovalAnswerSchema.exclude(['allow-session']).options],
    ['approvals', 'resolution_reason', ResolutionReasonSchema.options],
    ['budgets', 'scope', BudgetScopeSchema.options],
    ['budgets', 'basis', BudgetBasisSchema.options],
    ['budget_state', 'state', BudgetStateSchema.options],
    ['guardrail_decisions', 'taint_state', TaintStateSchema.options],
    ['egress_hosts', 'class', EgressClassSchema.options],
    ['egress_hosts', 'scope', EgressScopeSchema.options],
    ['needs_you', 'reason', NEEDS_YOU_REASONS],
  ];
  it.each(cases)('%s.%s', (table, column, values) => {
    expect(checkList(table, column)).toEqual(sorted(values));
  });
});

describe('sessions, runs and the log', () => {
  beforeEach(base);

  it('allows one active session per conversation', () => {
    const second = {
      conversation_id: 'cnv_1',
      opened_reason: 'clear',
      seed: 'empty',
      created_at: 1,
    };
    expect(() => insert('sessions', { id: 'ses_2', ...second })).toThrow(/UNIQUE/);
    insert('sessions', { id: 'ses_2', ...second, status: 'closed', closed_at: 1 });
  });

  it('refuses a hold reason outside held and an unknown state', () => {
    expect(() => runRow({ hold_reason: 'budget' })).toThrow(/CHECK/);
    expect(() => runRow({ status: 'stopped' })).toThrow(/CHECK/);
    runRow({ status: 'held', hold_reason: 'budget' });
  });

  it('caps a log payload at 64 KB and refuses seq 0', () => {
    const event = (seq: number, payload: string) =>
      insert('session_events', {
        session_id: 'ses_1',
        seq,
        type: 'message.created',
        v: 1,
        at: 0,
        principal: 'local-desktop',
        payload,
      });
    expect(() => event(1, JSON.stringify({ s: 'x'.repeat(65_536) }))).toThrow(/CHECK/);
    expect(() => event(0, '{}')).toThrow(/CHECK/);
    expect(() => event(1, 'not json')).toThrow(/CHECK/);
    event(1, JSON.stringify({ s: 'x'.repeat(60_000) }));
  });

  it('needs an agent id exactly on agent messages', () => {
    const msg = (id: string, fields: Record<string, unknown>) =>
      insert('messages', {
        id,
        conversation_id: 'cnv_1',
        session_id: 'ses_1',
        ord: 1,
        status: 'complete',
        blocks: '[]',
        first_seq: 1,
        last_seq: 1,
        created_at: 0,
        updated_at: 0,
        ...fields,
      });
    expect(() => msg('msg_1', { author_kind: 'agent' })).toThrow(/CHECK/);
    expect(() => msg('msg_1', { author_kind: 'user', author_agent_id: 'agt_1' })).toThrow(/CHECK/);
    msg('msg_1', { author_kind: 'agent', author_agent_id: 'agt_1' });
  });

  it('enforces the R98 ALTER foreign keys', () => {
    expect(() => run("update conversations set active_session_id = 'ses_missing'")).toThrow(
      /FOREIGN KEY/,
    );
    run("update conversations set active_session_id = 'ses_1'");
    run("update conversations set external_thread_key = 'acc_1:t'");
    expect(() =>
      run(`insert into conversations (id, kind, title, external_thread_key, created_at, updated_at)
           values ('cnv_2', 'session', 'x', 'acc_1:t', 0, 0)`),
    ).toThrow(/UNIQUE/);

    const form = (id: string, runId: string) =>
      run(
        `insert into secure_forms (id, origin, purpose_key, fields, expires_at, created_at, run_id)
         values (@id, 'agent', 'k', '[]', 0, 0, @runId)`,
        { id, runId },
      );
    expect(() => form('sfm_1', 'run_missing')).toThrow(/FOREIGN KEY/);
    runRow();
    form('sfm_1', 'run_1');
    run("delete from runs where id = 'run_1'");
    expect(t.db.conn.prepare('select count(*) from secure_forms').pluck().get()).toBe(0);
  });

  it('cascades a deleted conversation through sessions, runs and the log', () => {
    runRow();
    insert('session_events', {
      session_id: 'ses_1',
      seq: 1,
      type: 'session.opened',
      v: 1,
      at: 0,
      principal: 'system',
      payload: '{}',
    });
    run("delete from conversations where id = 'cnv_1'");
    for (const table of ['sessions', 'runs', 'session_events'])
      expect(t.db.conn.prepare(`select count(*) from ${table}`).pluck().get(), table).toBe(0);
    expect(t.db.conn.pragma('foreign_key_check')).toEqual([]);
  });
});

describe('guardrails tables', () => {
  it('keeps one budget per scope and agent, and no agent on workspace budgets', () => {
    const budget = (id: string, fields: Record<string, unknown>) =>
      insert('budgets', {
        id,
        limit_micro_usd: 1,
        basis: 'billable',
        created_at: 0,
        updated_at: 0,
        ...fields,
      });
    expect(() => budget('bud_x', { scope: 'run' })).toThrow(/UNIQUE/);
    expect(() => budget('bud_x', { scope: 'agent-day', limit_tokens: 200_000 })).toThrow(/CHECK/);
    expect(() => budget('bud_x', { scope: 'workspace-month', warn_ratio: 0.3 })).toThrow(/CHECK/);
    budget('bud_x', { scope: 'workspace-month' });
  });

  it('allows only the one guardrail_state row', () => {
    expect(() => run('insert into guardrail_state (id) values (2)')).toThrow(/CHECK/);
  });

  it('refuses an always-allow rule that is ask-effect and unattended', () => {
    const rule = {
      id: 'rul_1',
      effect: 'ask',
      matcher: '{}',
      status: 'active',
      source: 'settings',
      created_by: 'local-desktop',
      created_at: 0,
    };
    expect(() => insert('guardrail_rules', { ...rule, applies_unattended: 1 })).toThrow(/CHECK/);
    insert('guardrail_rules', rule);
  });

  it('ties approval answers to the answered state and a run to every kind but remote_call', () => {
    const approval = (fields: Record<string, unknown>) =>
      insert('approvals', {
        id: 'apr_1',
        kind: 'remote_call',
        blocking: 0,
        reason_codes: '[]',
        details: '[]',
        options: '[]',
        requested_at: 0,
        ...fields,
      });
    expect(() => approval({ kind: 'tool' })).toThrow(/CHECK/);
    expect(() => approval({ answer: 'deny' })).toThrow(/CHECK/);
    expect(() => approval({ state: 'answered' })).toThrow(/CHECK/);
    approval({ state: 'answered', answer: 'deny', resolution_reason: 'answered' });
  });

  it('keys tainted files by host and path', () => {
    const mark = (host: string | null) =>
      insert('tainted_files', {
        path: '/a',
        host_id: host,
        sha256: 'a'.repeat(64),
        session_id: 'ses_1',
        run_id: 'run_1',
        at: 0,
      });
    mark(null);
    expect(() => mark(null)).toThrow(/UNIQUE/);
    mark('hst_1');
  });

  it('refuses global egress entries with a scope id and duplicate entries', () => {
    const host = (fields: Record<string, unknown>) =>
      insert('egress_hosts', { class: 'fetch-only', source: 'user', created_at: 0, ...fields });
    expect(() => host({ host: 'a.example', scope: 'global', scope_id: 'agt_1' })).toThrow(/CHECK/);
    expect(() => host({ host: 'pypi.org', scope: 'global' })).toThrow(/UNIQUE/);
    expect(() => host({ host: 'A.example', scope: 'global' })).toThrow(/CHECK/);
    host({ host: 'pypi.org', scope: 'repo', scope_id: '/work' });
  });

  it('marks revocations in guardrail_narrowings with the "revoked" value only', () => {
    const narrowing = (col: string, value: string) =>
      insert('guardrail_narrowings', {
        tbl: 'agents',
        row_key: 'agt_1',
        col,
        value,
        at: 0,
        by: 'x',
      });
    expect(() => narrowing('*', '"ask"')).toThrow(/CHECK/);
    narrowing('*', '"revoked"');
  });
});

describe('needs_you', () => {
  it('accepts only the four key families', () => {
    const row = (key: string) =>
      insert('needs_you', { key, reason: 'approval', title_key: 'k', href: '/', pending_since: 0 });
    expect(() => row('task:tsk_1')).toThrow(/CHECK/);
    for (const key of ['run:run_1', 'apr:apr_1', 'push:tsk_1', 'home:cal_1']) row(key);
  });
});
