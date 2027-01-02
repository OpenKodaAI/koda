import type { GuardrailLimits } from '@koda/contracts/entities/guardrails';
import { KodaError, type Clock } from '../../kernel';

/**
 * Loop limits of L09 §5.12, per run, in memory: steps (model calls + tool calls), wall time
 * counted **only while `running`**, identical consecutive calls, `guardrail.repeated_call`
 * results and consecutive failed tool calls. The run driver reports what happens and acts on the
 * verdict: a `limit` approval, the call returned unexecuted, or the run failed `loop_detected`.
 * Across a restart the driver seeds the counts from the persisted run (`steps_count`, the time
 * already spent running).
 */

export type LoopLimit = 'steps' | 'wall_time' | 'consecutive_failures';

export type LimitVerdict =
  | { kind: 'ok' }
  /** A `limit` approval ("Continue for another N steps?"), L06 row 7. */
  | { kind: 'approval'; limit: LoopLimit }
  /** The call is not executed and returns `guardrail.repeated_call`. */
  | { kind: 'repeated_call' }
  /** The run fails `loop_detected` (L06 row 26). */
  | { kind: 'loop_detected' };

export interface RunLimitConfig {
  /** The agent's `max_steps_per_run` (L10 §2). */
  maxSteps: number;
  /** The agent's `max_run_minutes` (L10 §2). */
  maxRunMinutes: number;
  unattended: boolean;
  /** The automation's max run time (L18), unattended runs only. */
  automationMaxMinutes?: number | null;
  /** Seeds after a restart (or a new drive of the same run: a resume). */
  steps?: number;
  runningMs?: number;
  failures?: number;
  repeatedResults?: number;
  /** The last call's `tool \0 args_digest` and how many identical calls ended the run so far. */
  lastCall?: string | null;
  identical?: number;
}

interface RunCounters {
  stepLimit: number;
  wallLimitMs: number;
  stepsPerGrant: number;
  wallPerGrantMs: number;
  steps: number;
  runningMs: number;
  runningSince: number | null;
  waitedMs: number;
  waitingSince: number | null;
  lastCall: string | null;
  identical: number;
  repeatedResults: number;
  failures: number;
}

export interface LoopLimits {
  begin(runId: string, config: RunLimitConfig): void;
  /** The run entered `running`: its wall clock runs. */
  enterRunning(runId: string): void;
  /** The run left `running` (waiting, held, paused…): its wall clock stops. */
  leaveRunning(runId: string): void;
  /** One step (a model call or a tool call) is about to start. */
  step(runId: string): LimitVerdict;
  /** Before a tool call: the identical-call rule. */
  beforeToolCall(runId: string, call: { toolName: string; argsDigest: string }): LimitVerdict;
  /** After a tool call: the consecutive-failure rule. */
  afterToolCall(runId: string, ok: boolean): LimitVerdict;
  /** `continue` answered on the `limit` approval: grant the same amount again. */
  continued(runId: string, limit: LoopLimit): void;
  runningMs(runId: string): number;
  /** How long the run has stood still, for an answer of the person. 0 for a run that is over. */
  waitedMs(runId: string): number;
  end(runId: string): void;
}

export function createLoopLimits(clock: Clock, limits: () => GuardrailLimits): LoopLimits {
  const runs = new Map<string, RunCounters>();
  const elapsed = (c: RunCounters) =>
    c.runningMs + (c.runningSince === null ? 0 : clock.now() - c.runningSince);
  const counters = (runId: string): RunCounters | undefined => runs.get(runId);
  /**
   * The counters of a run that takes a step or a call. A run the driver did not `begin` (a
   * resume that skipped it, a restart) has no step, wall-time, identical-call or failure limit,
   * so it is refused rather than let through (adv-m3 guardrails #16); `begin` seeds a resumed
   * run from its persisted counts.
   */
  const required = (runId: string): RunCounters => {
    const c = runs.get(runId);
    if (!c) throw new KodaError('core.internal', { detail: 'loop limits: run not begun' });
    return c;
  };

  return {
    begin(runId, config) {
      const settings = limits();
      let wallMinutes = config.maxRunMinutes;
      if (config.unattended) {
        wallMinutes = Math.min(wallMinutes, settings.unattendedWallMinutes);
        if (config.automationMaxMinutes) {
          wallMinutes = Math.min(wallMinutes, config.automationMaxMinutes);
        }
      }
      runs.set(runId, {
        stepLimit: config.maxSteps,
        wallLimitMs: wallMinutes * 60_000,
        stepsPerGrant: config.maxSteps,
        wallPerGrantMs: wallMinutes * 60_000,
        steps: config.steps ?? 0,
        runningMs: config.runningMs ?? 0,
        runningSince: null,
        waitedMs: 0,
        waitingSince: null,
        lastCall: config.lastCall ?? null,
        identical: config.identical ?? 0,
        repeatedResults: config.repeatedResults ?? 0,
        failures: config.failures ?? 0,
      });
    },
    enterRunning(runId) {
      const c = counters(runId);
      if (!c || c.runningSince !== null) return;
      c.runningSince = clock.now();
      c.waitedMs += c.waitingSince === null ? 0 : clock.now() - c.waitingSince;
      c.waitingSince = null;
    },
    leaveRunning(runId) {
      const c = counters(runId);
      if (!c || c.runningSince === null) return;
      c.runningMs += clock.now() - c.runningSince;
      c.runningSince = null;
      c.waitingSince = clock.now();
    },
    step(runId) {
      const c = required(runId);
      if (elapsed(c) >= c.wallLimitMs) return { kind: 'approval', limit: 'wall_time' };
      if (c.steps >= c.stepLimit) return { kind: 'approval', limit: 'steps' };
      c.steps += 1;
      return { kind: 'ok' };
    },
    beforeToolCall(runId, call) {
      const c = required(runId);
      const key = `${call.toolName}\u0000${call.argsDigest}`;
      c.identical = c.lastCall === key ? c.identical + 1 : 1;
      c.lastCall = key;
      if (c.identical <= limits().identicalCalls) return { kind: 'ok' };
      c.repeatedResults += 1;
      return c.repeatedResults >= limits().repeatedCallResults
        ? { kind: 'loop_detected' }
        : { kind: 'repeated_call' };
    },
    afterToolCall(runId, ok) {
      const c = required(runId);
      c.failures = ok ? 0 : c.failures + 1;
      return c.failures >= limits().consecutiveFailures
        ? { kind: 'approval', limit: 'consecutive_failures' }
        : { kind: 'ok' };
    },
    continued(runId, limit) {
      const c = counters(runId);
      if (!c) return;
      if (limit === 'steps') c.stepLimit = c.steps + c.stepsPerGrant;
      else if (limit === 'wall_time') c.wallLimitMs = elapsed(c) + c.wallPerGrantMs;
      else c.failures = 0;
    },
    runningMs: (runId) => {
      const c = counters(runId);
      return c ? elapsed(c) : 0;
    },
    waitedMs: (runId) => {
      const c = counters(runId);
      if (!c) return 0;
      return c.waitedMs + (c.waitingSince === null ? 0 : clock.now() - c.waitingSince);
    },
    end(runId) {
      runs.delete(runId);
    },
  };
}
