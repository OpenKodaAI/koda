import type { WriteTx } from '../../db';
import type { ToolCallOutcome, ToolCallRequest } from '../../tools';

/**
 * Ports of boot recovery and the quit side of the run lifecycle (`engine/recovery`, L06 §6, L01
 * §5.2 step 8 and §5.5; package V). A subdirectory of `engine` with its own surface, imported
 * only by `core/api/compose`. It works on S's engine context and run transitions directly (same
 * module); every other port is another package's, adapted in `compose/recovery.ts`.
 */

// ---------------------------------------------------------------------------------------------
// Offered

/** What boot recovery did (logged, and read by tests). */
export interface RecoveryReport {
  /** Step 2–4: runs moved to `interrupted` by this boot (rows 33, 34, 35). */
  interrupted: string[];
  /** Step 4: calls left `unknown` (an `outcome_unknown` approval each) or `failed`. */
  unknown: string[];
  failed: string[];
  /** Step 4: calls never decided (`pending`) closed `cancelled`. */
  cancelled: string[];
  /** Step 5: model steps closed `failed`, and the messages they streamed closed `stopped`. */
  modelSteps: string[];
  stoppedMessages: string[];
  /** Step 6: native runs whose waiting calls were re-attached to their approvals. */
  rehydrated: string[];
  /** Step 7: runs re-queued at the head by the `safe` policy. */
  resumed: string[];
  /** Step 1: settles once the orphans of earlier boots are signalled and their rows closed. */
  reaped: Promise<{ reaped: string[]; skipped: string[] }>;
}

export interface BootArgs {
  previousShutdown: 'clean' | 'running' | 'none';
  previousBootStable: boolean;
  bootId: string;
}

// ---------------------------------------------------------------------------------------------
// Consumed

/** P (L06 §6.1 step 1): signal orphans of earlier boots whose pid and start time still match. */
export interface OrphanReaper {
  reapOrphans(bootId: string): Promise<{ reaped: string[]; skipped: string[] }>;
}

/** T (L08 §4.1 at boot): the open calls of the dead Core. */
export interface OpenCalls {
  /**
   * Every `running` call: in a remote-effect, process or home-effect set → `unknown` with its
   * `outcome_unknown` approval; otherwise → `failed` with `run.interrupted` and the synthetic
   * "did not complete" result.
   */
  classifyRunning(): { stepId: string; status: 'unknown' | 'failed' }[];
  /** Every `pending` call (never decided) → `cancelled`. */
  cancelPending(): string[];
}

/** A: the open requests of a run whose CLI died with the Core (row 34). */
export interface RecoveryRequests {
  takeLostRetries(tx: WriteTx): string[];
  cancelForRun(runId: string, tx: WriteTx): void;
  /**
   * U: the pending agent inputs of a native run the dead Core left (rows 33, 35): no call waits on
   * them any more (the question or Secure Form call failed `run.interrupted` at step 4), so
   * they are closed and the model asks again when the run resumes.
   */
  cancelInputs?(runId: string, tx: WriteTx): void;
}

/** T: a call's approval wait (the pipeline's `ToolApprovals.wait`). */
export interface CallWaits {
  wait(approvalId: string, signal: AbortSignal): Promise<string>;
}

/** T: one call through the pipeline; a stored call resumes where it stopped (L08 §5.3 step 5). */
export interface CallRunner {
  run(call: ToolCallRequest, signal: AbortSignal): Promise<ToolCallOutcome>;
}

/** N: the run driver as the scheduler and the quit path see it. */
export interface DriverHandle {
  start(runId: string): Promise<void> | void;
  abort(runId: string, reason: 'stop' | 'kill' | 'quit'): void;
  /** The kill switch and quit: every driven run is cut. */
  abortAll?(reason: 'kill' | 'quit'): void;
  driving(): readonly string[];
  quit(): Promise<void>;
  /** Rows 16, 16a: a steer that arrived while no driver watched the run closes its requests. */
  catchUp?(runId: string): void;
}

/** L26 `runs.autoResume` and A's kill switch, read at boot. */
export interface RecoverySettings {
  autoResume(): 'off' | 'safe';
}

export interface KillSwitchState {
  isEngaged(): boolean;
}
