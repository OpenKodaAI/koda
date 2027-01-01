import * as z from 'zod';
import type { Logger } from '../../kernel';
import type { ToolCallRequest } from '../../tools';
import type { EngineCtx } from '../runs/context';
import type { RunDriverPort, RunTransitions } from '../runs/ports';
import type { CallRunner, CallWaits, DriverHandle } from './ports';

/**
 * L06 §6.1 step 6 (rows 23a, 35; L08 AC 22): calls the dead Core left `awaiting_approval` in a
 * non-terminal native run. Their approvals survive the restart, but the in-memory wait that would
 * have run the call is gone. Each such call is re-attached to its approval at boot ("parked"), so
 * an answer never becomes a Retry grant (which would run the call again under a new step id).
 *
 * When the run next leaves for `running` (the answer of a `waiting_approval` run, or the dispatch
 * of a resumed `interrupted` one), the driver wrapper first takes the run's parked calls through
 * L08's pipeline under their own step ids: an allowed call is committed `running` and executed
 * once, a denied or expired one returns its denial, one still pending puts the run back in
 * `waiting_approval` (row 6) until it is answered. Only then does the run driver continue the run
 * with the model, so its next call sees every result.
 *
 * While the Core drains (L01 §5.5) a run the scheduler still dispatches is interrupted at once
 * (row 32) instead of being driven, and resumes at the next start.
 */

const CallSchema = z.object({
  step_id: z.string(),
  run_id: z.string(),
  session_id: z.string(),
  agent_id: z.string(),
  tool_name: z.string(),
  provider_call_id: z.string().nullable(),
  approval_id: z.string(),
});
type Parked = z.infer<typeof CallSchema> & { ctl: AbortController };

export interface Rehydration extends RunDriverPort {
  /** Step 6: parks every orphan waiting call; returns the runs they belong to. */
  park(): string[];
  /**
   * The kill switch (row 19) and quit: cuts every call being resumed here and every driven run
   * (adv-m3 r2 N2). `abort(runId)` (stop) cuts one run's.
   */
  abortAll(reason: 'kill' | 'quit'): void;
  /**
   * L01 §5.5: from now on a dispatched run is interrupted instead of driven; calls being resumed
   * are cut (`quit`) and their runs interrupted (row 32). Settles when those calls have ended.
   */
  drain(): Promise<void>;
  close(): void;
}

export interface RehydrationDeps {
  ctx: EngineCtx;
  transitions: RunTransitions;
  waits: CallWaits;
  calls: CallRunner;
  driver: DriverHandle;
  logger?: Logger | undefined;
}

export function createRehydration(deps: RehydrationDeps): Rehydration {
  const { ctx, transitions, driver } = deps;
  const parked = new Map<string, Parked>();
  /** Steps already taken once: a call the pipeline left waiting again is not retaken in a loop. */
  const taken = new Set<string>();
  const busy = new Map<string, Promise<void>>();
  const closing = new AbortController();
  /**
   * The controller each run's resumed calls run under (adv-m3 r2 N2): stop, the kill switch and
   * quit abort it, as they abort the driver's own (the same guarantee `run_again` has).
   */
  const controllers = new Map<string, AbortController>();
  const controllerOf = (runId: string) => {
    const current = controllers.get(runId);
    if (current && !current.signal.aborted) return current;
    const next = new AbortController();
    controllers.set(runId, next);
    return next;
  };
  let draining = false;
  const status = (runId: string) =>
    ctx.db.conn.prepare('select status from runs where id = ?').pluck().get(runId) as
      string | undefined;

  const request = (call: Parked): ToolCallRequest => {
    return {
      runId: call.run_id,
      stepId: call.step_id,
      sessionId: call.session_id,
      agentId: call.agent_id,
      toolName: call.tool_name,
      providerCallId: call.provider_call_id,
      // Only the step identity crosses recovery. The pipeline verifies and unseals its input.
      args: {},
    };
  };

  /** Takes the run's parked calls through the pipeline, oldest first. */
  async function settleCalls(runId: string): Promise<void> {
    const calls = [...parked.values()].filter((c) => c.run_id === runId);
    const ctl = controllerOf(runId);
    const signal = AbortSignal.any([closing.signal, ctl.signal]);
    for (const call of calls) {
      call.ctl.abort('handover');
      parked.delete(call.step_id);
      taken.add(call.step_id);
      const state = ctx.db.conn
        .prepare('select state from approvals where id = ?')
        .pluck()
        .get(call.approval_id);
      // Row 6: a call still waiting for its answer holds the run in `waiting_approval`.
      if (state === 'pending' && status(runId) === 'running') {
        transitions.apply(runId, 'approval_requested', 'system');
      }
      await deps.calls.run(request(call), signal);
      if (signal.aborted) return;
    }
  }

  /** The driver's own failure is logged here: nobody else awaits a dispatched run. */
  const drive = (runId: string): Promise<void> =>
    Promise.resolve(driver.start(runId)).catch((error: unknown) => {
      deps.logger?.warn('run driver stopped', { runId, error });
    });

  /**
   * L06 rows 10, 23 (adv-m3 engine #7): a call whose approval was answered while its run was not
   * `running` was left `awaiting_approval` by the pipeline (nothing ran). Its run's next start
   * takes it like a parked call, under its own step id, before the model continues. A run being
   * driven still has the pipeline's own wait on its calls: those are never taken here.
   */
  const answeredCalls = ctx.db.conn.prepare(
    `select c.step_id, c.run_id, c.session_id, c.agent_id, c.tool_name, c.provider_call_id,
            c.approval_id
       from tool_calls c join steps s on s.id = c.step_id join approvals a on a.id = c.approval_id
      where c.run_id = ? and c.status = 'awaiting_approval' and a.state <> 'pending'
      order by s.ord`,
  );
  function adopt(runId: string) {
    if (driver.driving().includes(runId)) return;
    for (const row of z.array(CallSchema).parse(answeredCalls.all(runId))) {
      if (parked.has(row.step_id) || taken.has(row.step_id)) continue;
      taken.add(row.step_id);
      parked.set(row.step_id, { ...row, ctl: new AbortController() });
    }
  }

  /** Nobody waits for a run that goes on, so what stops it is told here (R5769). */
  function start(runId: string): Promise<void> {
    const stopped = (error: unknown) => {
      deps.logger?.warn('run not taken up', { runId, error });
    };
    try {
      return go(runId).catch(stopped);
    } catch (error) {
      stopped(error);
      return Promise.resolve();
    }
  }

  function go(runId: string): Promise<void> {
    const pending = busy.get(runId);
    if (pending) return pending.then(() => start(runId));
    if (draining) {
      if (status(runId) === 'running') transitions.apply(runId, 'quit', 'system');
      return Promise.resolve();
    }
    adopt(runId);
    if (![...parked.values()].some((c) => c.run_id === runId)) return drive(runId);
    // A steer that returned the run to `running` supersedes its parked calls' approvals first.
    driver.catchUp?.(runId);
    const work = settleCalls(runId)
      .catch((error: unknown) => deps.logger?.warn('waiting calls not resumed', { runId, error }))
      .finally(() => {
        busy.delete(runId);
        controllers.delete(runId);
      });
    busy.set(runId, work);
    return work.then(() => {
      if (!closing.signal.aborted && status(runId) === 'running') return start(runId);
      return undefined;
    });
  }

  /** A parked call's approval settled: a run the answer returned to `running` goes on. */
  const wake = (runId: string) => {
    if (closing.signal.aborted || status(runId) !== 'running') return;
    if (driver.driving().includes(runId) || busy.has(runId)) return;
    void start(runId);
  };

  return {
    park() {
      const rows = z.array(CallSchema).parse(
        ctx.db.conn
          .prepare(
            `select c.step_id, c.run_id, c.session_id, c.agent_id, c.tool_name, c.provider_call_id,
                    c.approval_id
               from tool_calls c join runs r on r.id = c.run_id join steps s on s.id = c.step_id
              where c.status = 'awaiting_approval' and c.approval_id is not null
                and r.runtime = 'native'
                and r.status in ('waiting_approval', 'waiting_input', 'paused', 'held', 'interrupted')
              order by s.ord`,
          )
          .all(),
      );
      for (const row of rows) {
        const call: Parked = { ...row, ctl: new AbortController() };
        parked.set(row.step_id, call);
        void deps.waits.wait(row.approval_id, call.ctl.signal).then(
          () => {
            if (!call.ctl.signal.aborted) wake(row.run_id);
          },
          () => undefined,
        );
      }
      return [...new Set(rows.map((r) => r.run_id))];
    },
    start,
    abort(runId, reason) {
      controllers.get(runId)?.abort(reason);
      driver.abort(runId, reason);
    },
    abortAll(reason) {
      for (const ctl of controllers.values()) ctl.abort(reason);
      driver.abortAll?.(reason);
    },
    async drain() {
      draining = true;
      closing.abort('quit');
      const work = [...busy.entries()];
      for (const [runId] of work) {
        if (status(runId) === 'running') transitions.apply(runId, 'quit', 'system');
      }
      await Promise.allSettled(work.map(([, p]) => p));
    },
    close() {
      if (!closing.signal.aborted) closing.abort('close');
      for (const call of parked.values()) call.ctl.abort('close');
      parked.clear();
    },
  };
}
