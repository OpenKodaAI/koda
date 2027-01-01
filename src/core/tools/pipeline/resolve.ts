import * as z from 'zod';
import type { Db } from '../../db';
import { KodaError, type Clock } from '../../kernel';
import type { ToolCallOutcome, ToolSessionLog } from '../ports';
import { CallRowSchema, event, readCall, setStatus } from './calls';

/**
 * Leaving `unknown` (L08 §4.1): only an explicit human answer, through A's `outcome_unknown`
 * approval. `happened` → `done`, `skip` → `skipped` (synthetic results), `run_again` → the call
 * runs again with the same step id, only for calls Koda executed and while the run is live.
 * Never automatic, never by `full-access` or a rule.
 */

export type Resolution = 'happened' | 'skip' | 'run_again';

const SYNTHETIC: Record<'happened' | 'skip', string> = {
  happened: 'The user confirmed that this call happened. Its result is not available.',
  skip: 'The user confirmed that this call did not happen.',
};

const TERMINAL_RUN = new Set(['completed', 'failed', 'cancelled']);

export function resolveUnknown(
  deps: { db: Db; clock: Clock; log: ToolSessionLog },
  stepId: string,
  answer: Resolution,
): ToolCallOutcome {
  const row = readCall(deps.db, stepId);
  if (!row) throw new KodaError('tool.call_not_found', { params: { stepId } });
  if (row.status !== 'unknown')
    throw new KodaError('run.invalid_transition', { detail: `call is ${row.status}` });
  if (answer === 'run_again') {
    const run = z
      .object({ status: z.string() })
      .optional()
      .parse(deps.db.conn.prepare('select status from runs where id = ?').get(row.run_id));
    if (row.executor !== 'koda' || !run || TERMINAL_RUN.has(run.status)) {
      throw new KodaError('run.invalid_transition', { detail: 'run_again not offered' });
    }
  }
  const call = { sessionId: row.session_id, runId: row.run_id, stepId };
  const errorCode = answer === 'skip' ? 'run.step_skipped' : null;
  deps.db.write((tx) => {
    if (answer === 'run_again') {
      tx.conn
        .prepare("update tool_calls set resolution = 'run_again' where step_id = ?")
        .run(stepId);
    } else {
      setStatus(
        deps.log,
        tx,
        stepId,
        answer === 'happened' ? 'done' : 'skipped',
        deps.clock.now(),
        {
          resolution: answer,
          result_preview: SYNTHETIC[answer],
          error_code: errorCode,
        },
      );
    }
    event(deps.log, tx, call, 'tool.resolved', { stepId, resolution: answer });
  });
  if (answer === 'run_again') return { status: 'running', modelResult: '', errorCode: null };
  return {
    status: answer === 'happened' ? 'done' : 'skipped',
    modelResult: SYNTHETIC[answer],
    errorCode,
  };
}

export function recoverInterrupted(
  deps: { db: Db; clock: Clock; log: ToolSessionLog },
  markUnknown: (
    call: { sessionId: string; runId: string; stepId: string },
    executor: 'koda' | 'runtime',
  ) => unknown,
): { stepId: string; status: 'unknown' | 'failed' }[] {
  const rows = z.array(CallRowSchema).parse(
    deps.db.conn
      .prepare(
        // The call that a run waits for with `home` goes on when its answer comes (L06 §4.2).
        `select * from tool_calls c where c.status = 'running' and not (c.tool_name = 'delegate'
             and exists (select 1 from runs r where r.id = c.run_id and r.status = 'held'
               and r.hold_reason = 'home'))`,
      )
      .all(),
  );
  const out: { stepId: string; status: 'unknown' | 'failed' }[] = [];
  for (const row of rows) {
    const call = { sessionId: row.session_id, runId: row.run_id, stepId: row.step_id };
    if (row.unknown_class === 1) {
      markUnknown(call, row.executor);
      out.push({ stepId: row.step_id, status: 'unknown' });
      continue;
    }
    deps.db.write((tx) => {
      setStatus(deps.log, tx, row.step_id, 'failed', deps.clock.now(), {
        error_code: 'run.interrupted',
      });
      event(deps.log, tx, call, 'tool.failed', {
        stepId: row.step_id,
        runId: row.run_id,
        errorCode: 'run.interrupted',
      });
    });
    out.push({ stepId: row.step_id, status: 'failed' });
  }
  return out;
}
