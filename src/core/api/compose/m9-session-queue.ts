import type { ComputerKind } from '@koda/contracts/views/computer';
import type { EngineRuns } from '../../engine';
import { isKodaError, KodaError } from '../../kernel';
import type { SessionRuns } from './m9-session-runs';
import type { RunnerArea } from './runner';
import type { Kernel } from './types';

/**
 * The runs that wait for a browser or for the screen (`held`, `computer-busy`, L23 §5.1 and §5.7).
 * The oldest one goes first. A free place wakes one run, because each of them would take it.
 */
export function createComputerQueue(
  k: Kernel,
  deps: {
    engine: Pick<EngineRuns, 'transitions'>;
    runner: { driver: Pick<RunnerArea['driver'], 'untilRunning'> };
    runs: SessionRuns;
  },
) {
  const { runs } = deps;
  const held = k.db.conn
    .prepare<[], string>(
      `SELECT id FROM runs WHERE status = 'held' AND hold_reason = 'computer-busy'
        ORDER BY held_since, rowid`,
    )
    .pluck();
  /** What a run waits for. */
  const waits = new Map<string, ComputerKind>();
  /** Runs that were woken and have not used the place yet. */
  const woken = new Map<string, ComputerKind>();
  const freed = { browser: 0, desktop: 0 };

  /** The scheduler starts it as soon as the limits of L06 §5.4 allow. */
  const release = (runId: string) =>
    k.db.write((tx) =>
      deps.engine.transitions.apply(runId, 'clear', 'system', { holdReason: 'task-limit' }, tx),
    );

  function free(kind: ComputerKind) {
    freed[kind] += 1;
    k.db.whenIdle(() => {
      if (!k.db.conn.open) return;
      // There is one screen. The run that it was given to uses it or passes it on.
      if (kind === 'desktop' && [...woken.values()].includes(kind)) return;
      const next = held.all().find((runId) => waits.get(runId) === kind);
      if (next === undefined) return;
      woken.set(next, kind);
      release(next);
    });
  }

  /** The place of a run that was woken and does not take it. */
  function pass(runId: string) {
    const kind = woken.get(runId);
    waits.delete(runId);
    if (!woken.delete(runId) || kind === undefined) return;
    free(kind);
  }

  const openCall = k.db.conn
    .prepare<[string], number>(
      `SELECT 1 FROM tool_calls WHERE run_id = ?
         AND status IN ('pending', 'running', 'awaiting_approval') LIMIT 1`,
    )
    .pluck();

  return {
    free,
    pass,
    /**
     * Before the recovery of the engine (L06 §6.1). No session lives, so every place is free. A run
     * with a call that the dead Core left open goes the way of a run that was running.
     */
    recover() {
      for (const runId of held.all()) {
        if (openCall.get(runId) === undefined) {
          release(runId);
          continue;
        }
        k.db.write((tx) => {
          const { apply } = deps.engine.transitions;
          apply(runId, 'clear', 'system', {}, tx);
          apply(runId, 'boot_found', 'system', { autoResume: false }, tx);
        });
      }
    },
    /**
     * Runs `work`, which opens a session or takes a browser. While it is busy the run is held and
     * then tried again, so no model reads `computer.busy` (R4498).
     */
    async run<T>(
      runId: string,
      kind: ComputerKind,
      signal: AbortSignal,
      work: () => Promise<T>,
    ): Promise<T> {
      for (;;) {
        const before = freed[kind];
        try {
          const result = await work();
          waits.delete(runId);
          woken.delete(runId);
          return result;
        } catch (error) {
          const busy = isKodaError(error) && error.code === 'computer.busy';
          if (!busy || signal.aborted || runs.status(runId) !== 'running') {
            pass(runId);
            throw error;
          }
        }
        woken.delete(runId);
        waits.set(runId, kind);
        k.db.write((tx) => {
          const facts = { holdReason: 'computer-busy' as const };
          deps.engine.transitions.apply(runId, 'condition', 'system', facts, tx);
          tx.afterCommit(() => runs.limits.leaveRunning(runId));
        });
        // A place that became free between the refusal and the hold woke nobody.
        if (freed[kind] !== before) free(kind);
        const state = await deps.runner.driver.untilRunning(runId, signal);
        if (state !== 'running') {
          pass(runId);
          throw new KodaError('rpc.cancelled');
        }
        runs.limits.enterRunning(runId);
      }
    },
  };
}
export type ComputerQueue = ReturnType<typeof createComputerQueue>;
