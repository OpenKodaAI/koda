import type { EngineCtx } from '../runs/context';

/**
 * What a fresh drive seeds A's loop limits with (L09 §5.12; guardrails fixer's request): the time
 * the run already spent `running`, and the identical-call and failure counters of its tool calls,
 * so a restart or a pause and resume never resets them. Time comes from the run's
 * `run.state_changed` events: an interval opens at `to: running` and closes at `from: running`;
 * a close found at boot (`boot_found`) ends at the run's last earlier event (the Core was down in
 * between), so downtime never counts. The interval still open is the drive's own (not counted).
 */

export interface LoopSeed {
  runningMs: number;
  failures: number;
  repeatedResults: number;
  lastCall: string | null;
  identical: number;
}

interface EventRow {
  type: string;
  at: number;
  payload: string;
}

interface CallRow {
  tool_name: string;
  args_digest: string;
  status: string;
  error_code: string | null;
}

const COUNTED: ReadonlySet<string> = new Set(['done', 'failed', 'denied']);

export function loopSeedReader(ctx: EngineCtx): (runId: string) => LoopSeed {
  const events = ctx.db.conn.prepare(
    'select type, at, payload from session_events where run_id = ? order by seq',
  );
  const calls = ctx.db.conn.prepare(
    `select c.tool_name, c.args_digest, c.status, c.error_code from tool_calls c
       join steps s on s.id = c.step_id where c.run_id = ? order by s.ord`,
  );
  return (runId) => {
    let runningMs = 0;
    let since: number | null = null;
    let lastAt: number | null = null;
    for (const row of events.all(runId) as EventRow[]) {
      if (row.type === 'run.state_changed') {
        const p = JSON.parse(row.payload) as { from?: unknown; to?: unknown };
        if (p.from === 'running' && since !== null) {
          const crashed = p.to === 'interrupted' && lastAt !== null && lastAt < row.at;
          const end = crashed ? (lastAt ?? row.at) : row.at;
          runningMs += Math.max(0, end - since);
          since = null;
        }
        if (p.to === 'running') since = row.at;
      }
      lastAt = row.at;
    }
    let failures = 0;
    let repeatedResults = 0;
    let lastCall: string | null = null;
    let identical = 0;
    for (const call of calls.all(runId) as CallRow[]) {
      if (call.error_code === 'guardrail.repeated_call') repeatedResults += 1;
      if (!COUNTED.has(call.status)) continue;
      failures = call.status === 'done' ? 0 : failures + 1;
      const key = `${call.tool_name}\u0000${call.args_digest}`;
      identical = key === lastCall ? identical + 1 : 1;
      lastCall = key;
    }
    return { runningMs, failures, repeatedResults, lastCall, identical };
  };
}
