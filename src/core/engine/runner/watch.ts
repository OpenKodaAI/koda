import type { RunState } from '@koda/contracts/entities/session';
import type { EngineCtx } from '../runs/context';
import type { RunnerCommits } from './ports';

/**
 * What the driver learns from other writers, read after each commit (`feed.appended`): a run it
 * parked on its own approval leaving `waiting_*` (A answered it), and a steer of a run it drives
 * (S appended `run.steered`, L06 §5.5). One indexed read per watched run per commit.
 */

export interface RunWatch {
  /** Resolves with the run's state once it is no longer `waiting_approval`/`waiting_input`. */
  settled(runId: string, signal: AbortSignal): Promise<RunState | 'aborted'>;
  /**
   * Resolves `running` once the run is `running`, `ended` once it is terminal (or gone), `aborted`
   * when `signal` aborts first (L08's pipeline starts no call of a run that is not running, adv-m3
   * r2 N1).
   */
  untilRunning(runId: string, signal: AbortSignal): Promise<'running' | 'ended' | 'aborted'>;
  untilEnded(runId: string, signal: AbortSignal): Promise<RunState | 'aborted'>;
  /** Calls `onSteer` for each `run.steered` of the run appended after now; returns the stop. */
  steers(runId: string, onSteer: () => void): () => void;
  /** Last `run.steered` seq of the run (0 when none). */
  lastSteer(runId: string): number;
  close(): void;
}

const WAITING: ReadonlySet<string> = new Set(['waiting_approval', 'waiting_input']);
const TERMINAL: ReadonlySet<string> = new Set(['completed', 'failed', 'cancelled']);

export function createRunWatch(ctx: EngineCtx, commits: RunnerCommits): RunWatch {
  const status = ctx.db.conn.prepare('select status from runs where id = ?').pluck();
  const steerSeq = ctx.db.conn
    .prepare(
      "select coalesce(max(seq), 0) from session_events where run_id = ? and type = 'run.steered'",
    )
    .pluck();
  const waits = new Set<{
    runId: string;
    /** The states this wait ends on. */
    ends: (state: string) => boolean;
    done: (state: RunState | 'aborted') => void;
  }>();
  const steers = new Map<string, { seq: number; onSteer: () => void }>();
  const lastSteer = (runId: string) => steerSeq.get(runId) as number;

  const check = () => {
    for (const wait of [...waits]) {
      const state = status.get(wait.runId) as RunState | undefined;
      if (state === undefined || wait.ends(state)) wait.done(state ?? 'cancelled');
    }
    for (const [runId, entry] of steers) {
      const seq = lastSteer(runId);
      if (seq > entry.seq) {
        entry.seq = seq;
        entry.onSteer();
      }
    }
  };
  const off = commits.onCommit(check);

  const waitFor = (runId: string, signal: AbortSignal, ends: (state: string) => boolean) =>
    new Promise<RunState | 'aborted'>((resolve) => {
      const entry = {
        runId,
        ends,
        done(state: RunState | 'aborted') {
          waits.delete(entry);
          signal.removeEventListener('abort', onAbort);
          resolve(state);
        },
      };
      const onAbort = () => entry.done('aborted');
      if (signal.aborted) {
        resolve('aborted');
        return;
      }
      signal.addEventListener('abort', onAbort);
      waits.add(entry);
      check();
    });

  return {
    settled: (runId, signal) => waitFor(runId, signal, (state) => !WAITING.has(state)),
    untilEnded: (runId, signal) =>
      waitFor(runId, signal, (s) => TERMINAL.has(s) || s === 'interrupted'),
    async untilRunning(runId, signal) {
      const state = await waitFor(runId, signal, (s) => s === 'running' || TERMINAL.has(s));
      return state === 'aborted' ? 'aborted' : state === 'running' ? 'running' : 'ended';
    },
    steers(runId, onSteer) {
      steers.set(runId, { seq: lastSteer(runId), onSteer });
      return () => {
        if (steers.get(runId)?.onSteer === onSteer) steers.delete(runId);
      };
    },
    lastSteer,
    close() {
      off();
      for (const wait of [...waits]) wait.done('aborted');
      steers.clear();
    },
  };
}
