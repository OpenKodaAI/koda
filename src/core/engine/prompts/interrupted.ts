import { OUTCOME_UNKNOWN_RESULT, RESOLVED_RESULT, type ContextRun } from '../../context';
import { createKernelMeta, type WriteTx } from '../../db';
import type { EngineCtx } from '../runs/context';

/** L06 §6.2: keep the outcome separate from the runtime-controlled tool and target. */
export function interruptedCalls(
  ctx: EngineCtx,
  run: ContextRun,
  wrap: (source: string, value: string) => string,
) {
  const rows = ctx.db.conn
    .prepare(
      `select t.step_id,t.tool_name,t.target,t.resolution from tool_calls t
   where t.session_id=? and t.agent_id=? and t.executor='runtime'
   and (t.status='unknown' or (t.resolution in ('happened','skip') and exists (
      select 1 from session_events e where e.session_id=t.session_id and e.type='tool.resolved' and e.step_id=t.step_id
      and not exists(select 1 from session_events s join runs r on r.id=s.run_id
        where s.session_id=t.session_id and r.agent_id=t.agent_id and s.type='step.started' and s.seq>e.seq)
   ))) order by t.requested_at desc limit 32`,
    )
    .all(run.sessionId, run.agentId) as {
    step_id: string;
    tool_name: string;
    target: string | null;
    resolution: 'happened' | 'skip' | null;
  }[];
  return rows.map((row) => {
    const outcome = row.resolution ? RESOLVED_RESULT[row.resolution] : OUTCOME_UNKNOWN_RESULT;
    return (
      'A tool call was interrupted by a restart. ' +
      outcome +
      '.\n' +
      wrap('tool:' + row.step_id, [row.tool_name, row.target].filter(Boolean).join(' '))
    );
  });
}

const deniedKey = (runId: string) => 'runtime.approval_denied.' + runId;
export function denial(ctx: EngineCtx, tx: WriteTx, runId: string, clear: boolean) {
  if (clear) tx.conn.prepare('delete from kernel_meta where key=?').run(deniedKey(runId));
  else createKernelMeta(ctx).set(tx, deniedKey(runId), true);
}

/** An approval id comes only from the in-memory grant. Expiry by itself never authorizes a repeat. */
export function approvalPreamble(
  ctx: EngineCtx,
  runId: string,
  grant: string | undefined,
  wrap: (source: string, value: string) => string,
) {
  const denied = createKernelMeta(ctx).get(deniedKey(runId)) === true;
  const row =
    grant &&
    (ctx.db.conn
      .prepare(
        `select tool_name,target from approvals
   where id=? and run_id=? and state='expired' and kind in ('tool','instructions.write')`,
      )
      .get(grant, runId) as { tool_name: string; target: string | null } | undefined);
  const notice = denied
    ? 'denied: approval expired'
    : row
      ? 'The user approved ' +
        wrap('expired-tool', [row.tool_name, row.target].filter(Boolean).join(' ')) +
        ' after it timed out; you may repeat that call'
      : null;
  return {
    notice,
    started() {
      if (denied) ctx.db.write((tx) => denial(ctx, tx, runId, true));
    },
  };
}
