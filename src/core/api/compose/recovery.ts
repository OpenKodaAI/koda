import * as z from 'zod';
import {
  createBootRecovery,
  createCrash,
  createRehydration,
  createRunsV1,
  drainRuns,
  type BootArgs,
  type OpenCalls,
  type EngineRuns,
  type RecoveryReport,
} from '../../engine';
import type { RecoveryFacade } from '../routes/recovery';
import type { M3Area } from './m3';
import type { RunnerArea } from './runner';
import type { Kernel } from './types';

/**
 * Step 11 of the M3 breakdown §2.5 (package V): L06 §6.1's boot recovery over S's run table and
 * transitions, T's pipeline (open calls), P's registry (orphans), A's approvals and kill switch
 * and U's agent inputs (requests of a dead CLI run), run once before the RPC server serves; the
 * driver wrapper that finishes the calls a dead Core left waiting (step 6); the run half of the
 * quit drain (L01 §5.5); and the facade of `system.v1.listRuns` / `stopRuns` and `test.crash`.
 */
export interface RecoveryArea {
  recover(args: BootArgs): RecoveryReport;
  facade: RecoveryFacade;
  /** L01 §5.5: interrupt the runs in flight and wait for them, at most `budgetMs`. */
  drain(budgetMs: number): Promise<void>;
  close(): void;
}

const PendingSchema = z.array(
  z.object({ step_id: z.string(), run_id: z.string(), session_id: z.string() }),
);

/** T's side of step 4: `running` calls through the pipeline, `pending` ones closed here. */
function openCallsOf(k: Kernel, runner: RunnerArea): OpenCalls {
  return {
    classifyRunning: () => runner.pipeline().recoverInterrupted(),
    cancelPending() {
      const log = runner.driver.toolLog;
      return k.db.write((tx) => {
        const rows = PendingSchema.parse(
          tx.conn
            .prepare("select step_id, run_id, session_id from tool_calls where status = 'pending'")
            .all(),
        );
        const now = k.clock.now();
        for (const row of rows) {
          tx.conn
            .prepare("update tool_calls set status = 'cancelled', ended_at = ? where step_id = ?")
            .run(now, row.step_id);
          log.setStepStatus(tx, row.step_id, 'cancelled', now);
          log.append(tx, {
            sessionId: row.session_id,
            runId: row.run_id,
            stepId: row.step_id,
            type: 'tool.cancelled',
            payload: { stepId: row.step_id, runId: row.run_id, reason: 'core_restart' },
          });
        }
        return rows.map((r) => r.step_id);
      });
    },
  };
}

export function buildRecovery(
  k: Kernel,
  deps: { engineRuns: EngineRuns; m3: M3Area; runner: RunnerArea },
): RecoveryArea {
  const { engineRuns, m3, runner } = deps;
  const logger = k.logger.child({ module: 'recovery' });
  const rehydration = createRehydration({
    ctx: engineRuns.ctx,
    transitions: engineRuns.transitions,
    waits: runner.waits,
    calls: {
      run: (call, signal) => runner.pipeline().run(call, signal),
    },
    driver: runner.driver,
    logger,
  });
  // The scheduler starts runs through the wrapper, so a run first finishes its parked calls.
  engineRuns.attachDriver(rehydration);
  // Row 19 (adv-m3 r2 N2): the kill switch also cuts the calls the wrapper resumes.
  m3.runner.abortAll.set(() => {
    runner.compactions.kill();
    rehydration.abortAll('kill');
  });
  const boot = createBootRecovery({
    ctx: engineRuns.ctx,
    transitions: engineRuns.transitions,
    reaper: {
      async reapOrphans(bootId) {
        const reaped = await m3.procs.processes.registry.reapOrphans(bootId);
        await m3.procs.files.recover();
        return reaped;
      },
    },
    calls: openCallsOf(k, runner),
    requests: {
      takeLostRetries: (tx) => m3.safety.approvals.takeLostRetries(tx),
      cancelForRun(runId, tx) {
        m3.safety.approvals.cancel({ runId }, 'core_restart', tx);
        m3.toolInputs.inputs.cancelForRun(runId, tx);
      },
      cancelInputs: (runId, tx) => void m3.toolInputs.inputs.cancelForRun(runId, tx),
    },
    rehydration,
    settings: { autoResume: () => (k.settings.get('runs.autoResume') === 'off' ? 'off' : 'safe') },
    killSwitch: m3.safety.killSwitch,
    // Step 8 is the scheduler's first pass, once the Core is composed (not inside `openCore`).
    pass: () => engineRuns.scheduler.poke(),
    safeMode: k.config.safeMode,
    logger,
  });
  const v1 = createRunsV1({
    db: k.db,
    stop: (runId, principal) => void engineRuns.service.stop({ runId }, principal),
  });
  const crash = __KODA_TEST_HOOKS__
    ? createCrash({ clock: k.clock, kill: () => process.kill(process.pid, 'SIGKILL') })
    : undefined;
  return {
    recover(args) {
      runner.compactions.start();
      return boot.recover(args);
    },
    facade: {
      listRuns: (states) => v1.listRuns(states),
      stopRuns: (runIds, principal) => v1.stopRuns(runIds, principal),
      ...(crash
        ? {
            crash: (target: 'core' | 'renderer' | 'driver') => ({
              value: crash.crash(target),
              changeSeq: k.feed.head(),
            }),
          }
        : {}),
    },
    async drain(budgetMs) {
      // L01 §5.5 (adv-m3 engine #19): nothing is dispatched once the drain starts, so no queued
      // or held run is started only to be interrupted.
      engineRuns.scheduler.stop();
      await Promise.all([
        runner.compactions.close(),
        drainRuns({ clock: k.clock, driver: runner.driver, rehydration }, budgetMs),
      ]);
    },
    close: () => rehydration.close(),
  };
}
