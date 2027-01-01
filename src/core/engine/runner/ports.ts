import type { RuntimeKind } from '@koda/contracts/entities/runtime';
import type { ApprovalDetails } from '@koda/contracts/entities/approval';
import type { EffortLevel } from '@koda/contracts/entities/common';
import type { UsageCounts } from '@koda/contracts/entities/usage';
import type { WriteTx } from '../../db';
import type { AssembledTurn } from '../../context';
import type { RunRetry } from '../../provider-net';
import type { NativeRuntime } from '../../runtimes';
import type { ToolCallOutcome, ToolCallRequest } from '../../tools';

/**
 * Ports of the run driver (`engine/runner`, L06 §5 with L05's native runtime; package N). It is a
 * subdirectory of `engine` with its own surface, imported only by `core/api/compose`. Every
 * consumed port is another package's, adapted in `compose/runner.ts`.
 */

// ---------------------------------------------------------------------------------------------
// Offered

export interface RunDriver {
  /** Drives a dispatched run until it leaves `running` (scheduler calls it). Idempotent. */
  start(runId: string): Promise<void>;
  /** S: the run was stopped (`stop`), the kill switch fired (`kill`) or the Core quits. */
  abort(runId: string, reason: 'stop' | 'kill' | 'quit'): void;
  /** A's `InFlightWork` (kill switch): every model call and tool call in flight is cut. */
  abortAll(reason: 'kill' | 'quit'): void;
  /** Runs being driven now. */
  driving(): readonly string[];
  /** Graceful quit (L06 row 32): in-flight calls are cut, `running` runs become `interrupted`. */
  quit(): Promise<void>;
}

// ---------------------------------------------------------------------------------------------
// Consumed

/** X: assembly of one model call (L07 §5.1). */
export interface RunnerAssembler {
  assemble(runId: string, stepId: string, signal?: AbortSignal): Promise<AssembledTurn>;
  overflow?(runId: string, stepId: string, signal: AbortSignal): Promise<AssembledTurn>;
}

/** T: the tool pipeline (L08 §5.3) for one step's calls, in emission order. */
export interface RunnerTools {
  runStep(calls: readonly ToolCallRequest[], signal: AbortSignal): Promise<ToolCallOutcome[]>;
  /** On a host: finishes the call that held the run (row 31b). False while it has no answer. */
  continueHeld?(
    run: { runId: string; sessionId: string; agentId: string },
    signal: AbortSignal,
  ): Promise<boolean>;
}

/** A's loop limits (L09 §5.12), per run, in memory. */
export type RunLimit = 'steps' | 'wall_time' | 'consecutive_failures';
export type LimitVerdict =
  | { kind: 'ok' }
  | { kind: 'approval'; limit: RunLimit }
  | { kind: 'repeated_call' }
  | { kind: 'loop_detected' };

export interface RunnerLimits {
  begin(
    runId: string,
    config: {
      maxSteps: number;
      maxRunMinutes: number;
      unattended: boolean;
      steps?: number;
      runningMs?: number;
      failures?: number;
      repeatedResults?: number;
      lastCall?: string | null;
      identical?: number;
    },
  ): void;
  enterRunning(runId: string): void;
  leaveRunning(runId: string): void;
  step(runId: string): LimitVerdict;
  /** Before a tool call (the pipeline asks): the identical-call rule (L09 AC 29). */
  beforeToolCall?(runId: string, call: { toolName: string; argsDigest: string }): LimitVerdict;
  afterToolCall(runId: string, ok: boolean): LimitVerdict;
  continued(runId: string, limit: RunLimit): void;
  end(runId: string): void;
}

interface BudgetedCall {
  runId: string;
  rootRunId: string;
  agentId: string;
  modelId: string;
  inputTokens: number;
  maxOutputTokens: number;
}
type BudgetAnswer =
  /** `maxOutputTokens`: the output clamp (L09 AC 44), lower than asked when the budget is near. */
  | { kind: 'ok'; maxOutputTokens?: number }
  | { kind: 'ask'; details: ApprovalDetails }
  | { kind: 'hold' };

/** A's budgets (L09 §5.13) for the next call: go on, ask (run budget), or hold (agent/workspace). */
export interface RunnerBudgets {
  /** Of the ledger alone: a CLI turn has no estimate. */
  check(input: BudgetedCall & { externalRuntime?: true }): BudgetAnswer;
  /**
   * `check` for a native call that is made now (R5755). It counts as spent until `settle`. A call
   * that only does not fit because of others waits here, and `cut` means that the signal ended it.
   * `granted`: the person allowed this call.
   */
  admit(
    input: BudgetedCall & { granted?: boolean },
    signal: AbortSignal,
  ): Promise<
    | { kind: 'ok'; maxOutputTokens?: number; settle(left?: number): void }
    | Exclude<BudgetAnswer, { kind: 'ok' }>
    | { kind: 'cut' }
  >;
}

/** A host P's egress proxy refused for a sandboxed command of the run (L09 §5.11). */
export interface EgressRequest {
  host: string;
  hostClass: 'fetch-only' | 'write-capable';
  stepId: string | null;
  /** On a host where no proxy stands in between, one command would get the whole network (§5.10). */
  unconfined?: {
    /** Who is asked about: this command on this host. */
    subject: string;
    hostName: string;
    command: string;
  };
}

/** P's blocked connections, collected per run until the step's calls have ended. */
export interface RunnerEgress {
  next(runId: string): EgressRequest | undefined;
  asked(runId: string, request: EgressRequest): void;
  end(runId: string): void;
}

/** A: raising the run's own approvals (`limit`, `budget`) and superseding on a steer. */
export interface RunnerApprovals {
  raise(
    input: {
      kind: 'limit' | 'budget';
      limit: RunLimit | null;
      runId: string;
      details: ApprovalDetails;
      messageId: string | null;
    },
    tx: WriteTx,
  ): { approvalId: string };
  /** L09 §5.11: "Allow network access to <host>" for a host the run's command was refused. */
  raiseEgress(
    input: { runId: string; request: EgressRequest; messageId: string | null },
    tx: WriteTx,
  ): { approvalId: string };
  /** L06 rows 16, 16a: the run's blocking approvals are superseded (`steerWaits` on unknown). */
  supersede(runId: string, tx: WriteTx): { superseded: string[]; steerWaits: boolean };
  /** U's agent inputs of the run (a steer closes them, row 16). */
  cancelInputs(runId: string, tx: WriteTx): void;
}

/** The agent's run settings (L10 §2) and the model's output cap (L04 profile). */
export interface RunnerAgentFacts {
  forRun(run: { agentId: string; modelId: string }): {
    maxSteps: number;
    maxRunMinutes: number;
    maxOutputTokens: number | null;
  };
}

/** X: the snapshot from reported usage and the calibration (L07 §5.3, AC 5 and 6). */
export interface RunnerContextReport {
  /**
   * L21 §5.8, AC 8: the step's streamed text and reasoning, so a call cut before it reported usage
   * is estimated from what it streamed (X's `accounting.noteStreamed`).
   */
  streamed?(stepId: string, text: string): void;
  /** The model step closed (its ledger rows are written): X frees what it noted for it. */
  closed?(stepId: string): void;
  retryStep?(stepId: string, inputTokens: number): void;
  reported(input: {
    runId: string;
    sessionId: string;
    modelId: string;
    assembled: AssembledTurn;
    usage: UsageCounts;
  }): void;
}

/** The run title as one role call (L04 §5.8, R97, R115); never while the kill switch is on. */
export interface RunnerTitles {
  afterFirstReply(runId: string): Promise<void>;
}

export interface RunnerKillSwitch {
  isEngaged(): boolean;
}

/** `feed.appended` of the kernel bus: something committed (a transition, a steer, an answer). */
export interface RunnerCommits {
  onCommit(listener: () => void): () => void;
}

export interface RoutedCredential {
  credentialId: string;
  /** The effective primary skipped by this CLI attempt, only for an actual rotation. */
  rotationFrom?: string;
}

export interface RoutedModel extends RoutedCredential {
  runtime?: RuntimeKind;
  modelId: string;
  cooldownUntil: number | null;
  connectionId: string;
  effort: EffortLevel | null;
}

/** L04 selection and consent stay with providers and model-policy. S owns the run and events. */
export interface RunnerRouting {
  select(
    run: { agentId: string; modelId: string; effort: EffortLevel },
    unavailable?: ReadonlySet<string>,
  ): RoutedModel | null;
  /** On a host the chain belongs to the run: its desktop chose it (L24b §5.15). */
  fallbacks(agentId: string, runId: string): readonly { modelId: string; allowCrossing: boolean }[];
  crosses(from: RoutedModel, to: RoutedModel): boolean;
  permitted(runId: string, agentId: string, model: RoutedModel): boolean;
  rejectCredential(id: string): void;
  limit(model: RoutedModel, code: string, hint: number | null): number | null;
}

export interface RunnerPorts {
  routing?: RunnerRouting;
  runtime: NativeRuntime;
  retryModel: RunRetry;
  assembler: RunnerAssembler;
  tools: RunnerTools;
  limits: RunnerLimits;
  budgets: RunnerBudgets;
  approvals: RunnerApprovals;
  agents: RunnerAgentFacts;
  context: RunnerContextReport;
  killSwitch: RunnerKillSwitch;
  commits: RunnerCommits;
  titles?: RunnerTitles | undefined;
  /** Blocked egress of the run's commands (P2), asked about after the step's calls. */
  egress?: RunnerEgress | undefined;
  /**
   * G (L09 §5.15 effect 3): notes the URLs of the root run's user messages as free, before each
   * model step (a steer may have brought new ones).
   */
  urls?: { noteUserUrls(runId: string): void } | undefined;
  /** L04 `limitResetAt` of the run's credential: `hold_until` when the provider sent no hint. */
  usageReset?: { resetAt(runId: string): number | null } | undefined;
  /** Calls a Retry allowed while no step waited (L06 row 13): run first at the next dispatch. */
  retries?:
    | {
        takeGrants(runId: string): ToolCallRequest[];
        /** `run_again` calls of the run still executing (L06 §6.2): awaited before a step. */
        settled?(runId: string): Promise<void>;
        /** Cuts them with the run (stop, kill switch, quit; adv-m3 engine #10). */
        abort?(runId: string, reason: 'stop' | 'kill' | 'quit'): void;
        abortAll?(reason: 'kill' | 'quit'): void;
        /** Every `run_again` in flight has ended (the quit drain waits for it). */
        drained?(): Promise<void>;
      }
    | undefined;
}
