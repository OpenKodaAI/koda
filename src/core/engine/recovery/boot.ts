import * as z from 'zod';
import type { Logger } from '../../kernel';
import { OWN_RUNS_SQL } from '../mirror/rows';
import type { EngineCtx } from '../runs/context';
import type { RunTransitions } from '../runs/ports';
import { hasOpenAgentInput, hasOrWillHaveUnknownStep, hasUnknownStep } from '../runs/rows';
import { closeModelWork } from './model-steps';
import { autoResumes } from './policy';
import type {
  BootArgs,
  KillSwitchState,
  OpenCalls,
  OrphanReaper,
  RecoveryReport,
  RecoveryRequests,
  RecoverySettings,
} from './ports';
import type { Rehydration } from './rehydrate';

/**
 * L06 §6.1, the eight boot steps, run once before the RPC server accepts commands (L01 §5.2 step
 * 8; breakdown §2.5 step 11):
 *
 * 1. reap the orphans of earlier boots (P checks pid and start time; async, never blocks boot);
 * 2. `running` runs of another boot → `interrupted`, `recovery_count + 1` (row 33);
 * 3. external-runtime `waiting_*` runs → `interrupted`, their requests cancelled `core_restart`
 *    (row 34; the `run.interrupted` event is the inbox item);
 * 4. open calls (L08 §4.1): `running` in an unknown set → `unknown` with an `outcome_unknown`
 *    approval, otherwise `failed` (`run.interrupted`, synthetic result); `pending` → `cancelled`;
 *    a native `waiting_*` run with a classified call → `interrupted` (row 35);
 * 5. model steps → `failed`, their streaming messages → `stopped` with the partial text;
 * 6. native waits are rehydrated (`rehydrate.ts`);
 * 7. the resume policy (`policy.ts`) re-queues eligible runs at the head (row 37);
 * 8. a scheduler pass re-evaluates `held` runs and dispatches what was re-queued.
 *
 * Every write is a run transition, a tool-call change or a log append: nothing of the dead Core's
 * session log is rewritten except the snapshots §5.1 deletes when a message completes.
 */

export interface BootRecoveryDeps {
  ctx: EngineCtx;
  transitions: RunTransitions;
  reaper: OrphanReaper;
  calls: OpenCalls;
  requests: RecoveryRequests;
  rehydration: Rehydration;
  settings: RecoverySettings;
  killSwitch: KillSwitchState;
  /** Step 8: a scheduler pass (the real Core pokes it: it runs once composition is done). */
  pass(): void;
  safeMode: boolean;
  logger?: Logger | undefined;
}

const RunRowSchema = z.object({ id: z.string(), runtime: z.string(), status: z.string() });
const CandidateSchema = z.object({
  id: z.string(),
  interrupted_at: z.number().nullable(),
  recovery_count: z.number(),
});

const WAITING = "('waiting_approval', 'waiting_input')";

export function createBootRecovery(deps: BootRecoveryDeps) {
  const { ctx, transitions } = deps;

  const rows = (sql: string, ...args: unknown[]) =>
    z.array(RunRowSchema).parse(ctx.db.conn.prepare(sql).all(...args));
  const recoveryCount = ctx.db.conn.prepare('select recovery_count from runs where id = ?').pluck();

  function policyAt(args: BootArgs) {
    return {
      autoResume: deps.settings.autoResume(),
      killEngaged: deps.killSwitch.isEngaged(),
      safeMode: deps.safeMode,
      previousBootStable: args.previousBootStable,
      now: ctx.clock.now(),
    };
  }

  /**
   * Step 7's verdict, known when steps 2 and 4 interrupt a run (L06 §3.4: `run.interrupted`
   * carries `autoResume`; L25 adds no inbox item when it is true). `recoveryIncrement` is row 33's.
   */
  function willResume(runId: string, args: BootArgs, recoveryIncrement: number): boolean {
    const count = recoveryCount.get(runId);
    return autoResumes(
      {
        hasUnknownStep: hasOrWillHaveUnknownStep(ctx.db, runId),
        interruptedAt: ctx.clock.now(),
        recoveryCount: (typeof count === 'number' ? count : 0) + recoveryIncrement,
      },
      policyAt(args),
    );
  }

  /** Steps 2 and 3: the runs of row 33, and those of row 34 (they wait for the user). */
  function interruptRuns(args: BootArgs): { crashed: string[]; external: string[] } {
    const bootId = args.bootId;
    const out: string[] = [];
    const external: string[] = [];
    const running = rows(
      `select r.id, r.runtime, r.status from runs r
        where r.status = 'running' and coalesce(r.boot_id, '') <> ? and ${OWN_RUNS_SQL}`,
      bootId,
    );
    for (const run of running) {
      const autoResume = willResume(run.id, args, 1);
      const moved = ctx.db.write((tx) => {
        const to = transitions.apply(run.id, 'boot_found', 'system', { autoResume }, tx).to;
        if (to === 'interrupted' && run.runtime === 'native')
          deps.requests.cancelInputs?.(run.id, tx);
        return to;
      });
      if (moved === 'interrupted') out.push(run.id);
    }
    const waiting = rows(
      `select r.id, r.runtime, r.status from runs r
        where r.status in ${WAITING} and r.runtime <> 'native' and ${OWN_RUNS_SQL}`,
    );
    for (const run of waiting) {
      ctx.db.write((tx) => {
        deps.requests.cancelForRun(run.id, tx);
        const moved = transitions.apply(run.id, 'boot_found', 'system', { autoResume: false }, tx);
        if (moved.to === 'interrupted') {
          external.push(run.id);
        }
      });
    }
    return { crashed: out, external };
  }

  // The frame service expires abandoned rows before recovery. A clean shutdown can
  // also have settled the tool already, leaving no running call to classify.
  const lostElicitation = ctx.db.conn.prepare(`select 1 from mcp_elicitations i
    where i.run_id=? and i.state='expired' and exists(
      select 1 from session_events e where e.run_id=i.run_id and e.type='input.requested'
      and json_extract(e.payload,'$.requestId')=i.id and not exists(
        select 1 from session_events r where r.run_id=e.run_id and r.seq>e.seq
        and ((r.type='run.state_changed' and json_extract(r.payload,'$.to') not in ('paused','waiting_input'))
          or (r.type in ('input.answered','input.expired') and json_extract(r.payload,'$.requestId')=i.id))))
    limit 1`);
  /** Step 4, then row 35 for the native waits whose calls it classified. */
  function classifyCalls(args: BootArgs) {
    const classified = deps.calls.classifyRunning();
    const cancelled = deps.calls.cancelPending();
    const runOf = ctx.db.conn.prepare('select run_id from tool_calls where step_id = ?').pluck();
    const touched = new Set(
      [...classified.map((c) => c.stepId), ...cancelled].map((id) => runOf.get(id) as string),
    );
    const interrupted: string[] = [];
    for (const run of rows(
      `select r.id, r.runtime, r.status from runs r where r.runtime = 'native' and ${OWN_RUNS_SQL}
        and (r.status in ${WAITING} or (r.status = 'paused' and r.resume_to = 'waiting_input'))`,
    )) {
      // A crash after the call's classification can leave an orphan even on a later boot.
      const orphan =
        run.status !== 'waiting_approval' &&
        (hasOpenAgentInput(ctx.db, run.id) || !!lostElicitation.get(run.id));
      if (!orphan && !touched.has(run.id)) continue;
      if (run.status === 'paused') {
        ctx.db.write((tx) => deps.requests.cancelInputs?.(run.id, tx));
        continue;
      }
      const autoResume = willResume(run.id, args, 0);
      const moved = ctx.db.write((tx) => {
        const to = transitions.apply(
          run.id,
          'boot_found',
          'system',
          { requestOpen: false, autoResume },
          tx,
        ).to;
        // A waiting agent input has no call left to deliver it to (adv-m3 engine #4).
        if (to === 'interrupted') deps.requests.cancelInputs?.(run.id, tx);
        return to;
      });
      if (moved === 'interrupted') interrupted.push(run.id);
    }
    return {
      unknown: classified.filter((c) => c.status === 'unknown').map((c) => c.stepId),
      failed: classified.filter((c) => c.status === 'failed').map((c) => c.stepId),
      cancelled,
      interrupted,
    };
  }

  /**
   * Step 7. The runs the previous Core left interrupted: those this boot moved (rows 33, 35), and
   * those its graceful quit moved (row 32: they ran under the previous boot id and were never
   * recovered). A CLI run stopped at a question (row 34; its request is gone) and runs left
   * interrupted for the user at an earlier boot keep waiting for the user.
   */
  function resume(args: BootArgs, found: readonly string[], external: readonly string[]): string[] {
    // Row 32 runs: those of the previous Core when it shut down cleanly, and (adv-m3 engine #15)
    // any earlier quit's run still announced `autoResume: true` (a boot that died before this
    // step never re-queued nor re-announced it).
    const previous = args.previousShutdown === 'clean' ? String(Number(args.bootId) - 1) : '';
    const candidates = z.array(CandidateSchema).parse(
      ctx.db.conn
        .prepare(
          `select id, interrupted_at, recovery_count from runs r where status = 'interrupted'
             and ${OWN_RUNS_SQL}
             and coalesce(error_code, '') <> 'run.user_stopped'
             and (id in (select value from json_each(?))
                  or (recovery_count = 0
                      and (boot_id = ?
                           or (cast(boot_id as integer) < cast(? as integer)
                               and (select json_extract(e.payload, '$.autoResume') from events e
                                     where e.name = 'run.interrupted' and e.entity_kind = 'run'
                                       and e.entity_id = r.id
                                     order by e.seq desc limit 1) = 1))))
             and id not in (select value from json_each(?))
           order by queue_ord`,
        )
        .all(JSON.stringify(found), previous, args.bootId, JSON.stringify(external)),
    );
    const at = policyAt(args);
    const resumed: string[] = [];
    for (const run of candidates) {
      const eligible = autoResumes(
        {
          hasUnknownStep: hasUnknownStep(ctx.db, run.id),
          interruptedAt: run.interrupted_at,
          recoveryCount: run.recovery_count,
        },
        at,
      );
      if (eligible && transitions.apply(run.id, 'resume', 'system').to === 'queued') {
        resumed.push(run.id);
        continue;
      }
      reannounce(run.id);
    }
    return resumed;
  }

  /**
   * A run announced with `autoResume: true` (a quit's forecast, row 32) that this boot does not
   * re-queue is announced again with `false`, so the inbox tells the user (L25 §5.2).
   */
  function reannounce(runId: string): void {
    const last = ctx.db.conn
      .prepare(
        `select payload from events where name = 'run.interrupted'
           and entity_kind = 'run' and entity_id = ? order by seq desc limit 1`,
      )
      .pluck()
      .get(runId);
    if (typeof last !== 'string') return;
    const payload = z.record(z.string(), z.json()).safeParse(JSON.parse(last));
    if (!payload.success || payload.data['autoResume'] !== true) return;
    ctx.db.write((tx) =>
      ctx.record(tx, 'run.interrupted', { ...payload.data, autoResume: false }, 'system', {
        kind: 'run',
        id: runId,
      }),
    );
  }

  return {
    recover(args: BootArgs): RecoveryReport {
      const reaped = deps.reaper.reapOrphans(args.bootId).catch((error: unknown) => {
        deps.logger?.warn('orphan processes not reaped', { error });
        return { reaped: [], skipped: [] };
      });
      ctx.cli?.recover();
      const interrupted = interruptRuns(args);
      ctx.db.write((tx) => {
        for (const runId of deps.requests.takeLostRetries(tx)) {
          transitions.apply(runId, 'retry_lost', 'system', {}, tx);
        }
      });
      const calls = classifyCalls(args);
      const model = ctx.db.write((tx) => closeModelWork(ctx, tx));
      const rehydrated = deps.rehydration.park();
      const found = [...interrupted.crashed, ...calls.interrupted];
      const resumed = resume(args, found, interrupted.external);
      if (!deps.safeMode) deps.pass();
      const report: RecoveryReport = {
        interrupted: [...found, ...interrupted.external],
        unknown: calls.unknown,
        failed: calls.failed,
        cancelled: calls.cancelled,
        modelSteps: model.modelSteps,
        stoppedMessages: model.stoppedMessages,
        rehydrated,
        resumed,
        reaped,
      };
      if (report.interrupted.length + calls.cancelled.length + model.modelSteps.length > 0) {
        deps.logger?.info('runs recovered', {
          interrupted: report.interrupted.length,
          unknown: calls.unknown.length,
          failed: calls.failed.length,
          resumed: resumed.length,
        });
      }
      return report;
    },
  };
}
