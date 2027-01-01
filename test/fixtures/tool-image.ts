import { seedToolRun, type MigratedTestDb } from '../../src/core/db/testing';

export function seedImageRead(t: MigratedTestDb, status: 'running' | 'done') {
  const { agentId, sessionId, runId } = seedToolRun(t);
  const step = t.ids.next('stp');
  t.db.write(({ conn }) => {
    conn
      .prepare(
        `insert into steps(id,run_id,session_id,kind,status,ord,created_at)
 values(?,?,?,'tool',?,1,0)`,
      )
      .run(step, runId, sessionId, status);
    conn
      .prepare(
        `insert into tool_calls(step_id,run_id,session_id,agent_id,tool_name,
 args_json,args_digest,classes,status,view_kind,requested_at)
 values(?,?,?,?,'read_file','{}',?,'[]',?,'block',0)`,
      )
      .run(step, runId, sessionId, agentId, 'a'.repeat(64), status);
  });
  return { agentId, sessionId, runId, step };
}
