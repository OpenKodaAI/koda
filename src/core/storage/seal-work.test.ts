import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { migratedTestDb, type MigratedTestDb } from '../db/testing';
import { hasTable } from './seal';
import { sealLiveWork } from './seal-work';

/**
 * L02 §4.4 sealing steps 1, 2 and 5 on a migrated database (the staged `koda.db.next` of a
 * restore or an import). Foreign keys are off so the rows need no agents or conversations.
 */

let t: MigratedTestDb;
beforeEach(() => {
  t = migratedTestDb();
  t.db.conn.pragma('foreign_keys = OFF');
});
afterEach(() => t.close());

const NOW = 1_800_000_000_000;

function seed() {
  const conn = t.db.conn;
  conn
    .prepare(
      `insert into sessions (id, conversation_id, opened_reason, seed, created_at, last_seq)
       values ('ses_1', 'cnv_1', 'new', 'empty', 0, 4)`,
    )
    .run();
  const run = conn.prepare(
    `insert into runs (id, session_id, conversation_id, agent_id, status, trigger,
       initiating_principal, queue_ord, runtime, model_id, provider_connection_id, effort,
       permission_mode, root_run_id, queued_at, updated_at)
     values (?, 'ses_1', 'cnv_1', 'agt_1', ?, 'user', 'local-desktop', ?, 'native', 'm', 'p',
       'medium', 'ask', ?, 0, 0)`,
  );
  const states = ['running', 'waiting_approval', 'interrupted', 'completed'];
  states.forEach((status, i) => run.run(`run_${i}`, status, i, `run_${i}`));
  conn
    .prepare(
      `insert into approvals (id, kind, blocking, run_id, reason_codes, details, options,
         requested_at)
       values ('apr_1', 'tool', 1, 'run_1', '[]', '[]', '["allow-once"]', 0)`,
    )
    .run();
  conn
    .prepare(
      `insert into processes (id, owner, pid, command_hash, boot_id, started_at)
       values ('prc_1', 'tool', 4242, 'h', '1', 0)`,
    )
    .run();
}

describe('sealing live work (L02 §4.4 steps 1, 2, 5)', () => {
  it('L06 AC 55: a restore or import leaves every previously non-terminal run cancelled with data.replaced', () => {
    seed();
    const conn = t.db.conn;
    expect(sealLiveWork(conn, (name) => hasTable(conn, name), NOW)).toEqual({ runs: 3 });
    const runs = conn
      .prepare('select id, status, error_code, ended_at from runs order by id')
      .all() as { id: string; status: string; error_code: string | null }[];
    expect(runs.map((r) => [r.status, r.error_code])).toEqual([
      ['cancelled', 'data.replaced'],
      ['cancelled', 'data.replaced'],
      ['cancelled', 'data.replaced'],
      ['completed', null],
    ]);
    const events = conn
      .prepare(
        "select seq, run_id, payload from session_events where type = 'run.state_changed' order by seq",
      )
      .all() as { seq: number; run_id: string; payload: string }[];
    expect(events.map((e) => e.seq)).toEqual([5, 6, 7]);
    expect(JSON.parse(events[1]?.payload ?? '{}')).toEqual({
      runId: 'run_1',
      from: 'waiting_approval',
      to: 'cancelled',
      errorCode: 'data.replaced',
    });
    expect(conn.prepare('select last_seq from sessions').pluck().get()).toBe(7);
    expect(conn.prepare('select state, resolution_reason from approvals').get()).toEqual({
      state: 'cancelled',
      resolution_reason: 'run_stopped',
    });
    expect(conn.prepare('select ended_at from processes').pluck().get()).toBe(NOW);
  });

  it('L02 AC 27: pending requests cannot reappear as local recovery or retry work', () => {
    seed();
    const conn = t.db.conn;
    conn.exec(`
      insert into approval_retry_waits(run_id) values ('run_1');
      insert into sandbox_commands(id,roots,git_before,instruction_before,started_at)
        values ('old','["foreign"]','["foreign"]','[["path","stamp",null]]',1);
      insert into steps(id,run_id,session_id,ord,kind,status,created_at)
        values ('stp_1','run_1','ses_1',0,'tool','running',0);
      insert into tool_calls(step_id,run_id,session_id,agent_id,tool_name,args_json,args_digest,
        classes,view_kind,status,requested_at)
        values ('stp_1','run_1','ses_1','agt_1','shell','{}',printf('%064x',0),'[]','shell','running',0);
    `);
    sealLiveWork(conn, (name) => hasTable(conn, name), NOW);
    expect.soft(conn.prepare('select run_id from approval_retry_waits').all()).toEqual([]);
    for (const table of ['steps', 'tool_calls']) {
      expect.soft(conn.prepare(`select status,ended_at,error_code from ${table}`).get()).toEqual({
        status: 'unknown',
        ended_at: NOW,
        error_code: 'data.replaced',
      });
    }
    expect(
      conn
        .prepare('select roots,git_before,instruction_before,scan_complete from sandbox_commands')
        .get(),
    ).toEqual({
      roots: '[]',
      git_before: '[]',
      instruction_before: '[]',
      scan_complete: 1,
    });
  });

  it('skips the tables a staged database of an older head does not have', () => {
    expect(sealLiveWork(t.db.conn, () => false, NOW)).toEqual({ runs: 0 });
  });
});
