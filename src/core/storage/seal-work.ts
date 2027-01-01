import type Database from 'better-sqlite3';

/**
 * Sealing steps 1, 2 and 5 of L02 §4.4 (restore and import alike; L06 §6.3, AC 55): a replaced
 * database must not boot with live work, or boot recovery would treat it as its own and repeat
 * side effects the source never saw complete (L06 §6.1). In the sealing transaction of
 * `koda.db.next`:
 *
 * 1. every non-terminal run becomes `cancelled` with `error_code = 'data.replaced'`, with a
 *    `run.state_changed` event appended to its session (the payload L06 §3.4 defines);
 * 2. every open request is cancelled. An in-flight tool's outcome remains unknown.
 *    Its command and retry records must never be resumed in the new database.
 * 5. open `processes` rows are closed, so boot reaps nothing that belongs to the source.
 *
 * The staged database may be at any head this binary knows: each statement runs only when its
 * tables exist (`has`). Written in SQL here because storage never imports the engine.
 */

const NON_TERMINAL =
  "('queued', 'running', 'waiting_approval', 'waiting_input', 'paused', 'held', 'interrupted')";

interface LiveRun {
  id: string;
  session_id: string;
  status: string;
}

/** Authority to execute a program or reattach a live process is local to its original workspace. */
function sealExecution(conn: Database.Database, has: (table: string) => boolean, now: number) {
  if (has('runtime_sessions')) {
    conn
      .prepare(
        `UPDATE runtime_sessions SET state='lost',external_id=NULL,
      resumable=0,full_access_ack_id=NULL,updated_at=? WHERE runtime<>'native'`,
      )
      .run(now);
  }
  if (has('acp_agents')) conn.exec('UPDATE acp_agents SET trusted_at=NULL');
  if (has('provider_credentials')) {
    // Empty means isolated but unbound. NULL would select the machine's system login.
    conn.exec(`UPDATE provider_credentials SET status='signed-out',
      config_dir=CASE WHEN config_dir IS NULL THEN NULL ELSE '' END WHERE kind='cli'`);
  }
  if (has('runtime_authorizations')) {
    conn.exec("UPDATE provider_credentials SET account=NULL,installation=NULL WHERE kind='cli'");
  }
  if (has('repos')) {
    conn.exec(`UPDATE repos SET trust='untrusted',trusted_at=NULL,git_config_hash=NULL,
      setup_script_hash_ok=NULL,archive_script_hash_ok=NULL`);
  }
  if (has('terminals')) conn.exec("UPDATE terminals SET state='exited',tmux_session=NULL");
  if (has('forge_sync')) conn.exec('DELETE FROM forge_sync');
}

export function sealLiveWork(
  conn: Database.Database,
  has: (table: string) => boolean,
  now: number,
  report?: (kind: string, id: string) => void,
): { runs: number } {
  sealExecution(conn, has, now);
  let runs = 0;
  if (has('runs') && has('sessions') && has('session_events')) {
    const live = conn
      .prepare(
        `select id, session_id, status from runs where status in ${NON_TERMINAL} order by queued_at, queue_ord, id`,
      )
      .all() as LiveRun[];
    const seqOf = conn.prepare('select last_seq from sessions where id = ?').pluck();
    const bump = conn.prepare('update sessions set last_seq = ? where id = ?');
    const append = conn.prepare(
      `insert into session_events (session_id, seq, type, v, at, principal, run_id, payload)
       values (?, ?, 'run.state_changed', 1, ?, 'system', ?, ?)`,
    );
    const cancel = conn.prepare(
      `update runs set status = 'cancelled', error_code = 'data.replaced', error_params = null,
         hold_reason = null, hold_until = null, resume_to = null, pause_requested = 0,
         ended_at = ?, updated_at = ? where id = ?`,
    );
    for (const run of live) {
      cancel.run(now, now, run.id);
      report?.('runs', run.id);
      const seq = ((seqOf.get(run.session_id) as number | undefined) ?? 0) + 1;
      const payload = {
        runId: run.id,
        from: run.status,
        to: 'cancelled',
        errorCode: 'data.replaced',
      };
      append.run(run.session_id, seq, now, run.id, JSON.stringify(payload));
      bump.run(seq, run.session_id);
    }
    runs = live.length;
  }
  cancelRequests(conn, has, now, report);
  if (has('approval_retry_waits')) conn.prepare('delete from approval_retry_waits').run();
  closeTools(conn, has, now);
  if (has('processes')) {
    conn.prepare('update processes set ended_at = ? where ended_at is null').run(now);
  }
  return { runs };
}

/** A source command cannot authorize a scan or a permission on the receiving machine. */
function closeTools(conn: Database.Database, has: (table: string) => boolean, now: number) {
  for (const table of ['steps', 'tool_calls']) {
    if (!has(table)) continue;
    const toolsOnly = table === 'steps' ? "and kind = 'tool'" : '';
    conn
      .prepare(
        `
      update ${table} set status = case when status='running' then 'unknown' else 'cancelled' end,
        ended_at = ?, error_code = 'data.replaced'
        where status in ('pending','running','awaiting_approval') ${toolsOnly}
    `,
      )
      .run(now);
  }
  if (has('sandbox_commands')) {
    // Keep fingerprints in quarantine. A new local review must authorize their use (L09 §5.10).
    conn
      .prepare(
        `
      update sandbox_commands set scan_complete = 1, finished_at = coalesce(finished_at, ?),
        roots = '[]', git_before = '[]', instruction_before = '[]', approval_id = null
        where scan_complete = 0 or approval_id is not null
    `,
      )
      .run(now);
  }
}

function cancelRequests(
  conn: Database.Database,
  has: (table: string) => boolean,
  now: number,
  report?: (kind: string, id: string) => void,
) {
  for (const table of ['approvals', 'agent_inputs', 'secure_forms']) {
    if (!has(table)) continue;
    const extra = table === 'approvals' ? ", resolution_reason = 'run_stopped'" : '';
    const rows = conn
      .prepare(
        `update ${table} set state = 'cancelled', answered_at = ? ${extra} where state = 'pending' returning id`,
      )
      .pluck()
      .all(now) as string[];
    for (const id of rows) report?.(table, id);
  }
}
