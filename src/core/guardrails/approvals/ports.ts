import type {
  ApprovalAnswer,
  ApprovalDetails,
  ApprovalKind,
  ResolutionReason,
} from '@koda/contracts/entities/approval';
import type { ReasonCode, RuleFields } from '@koda/contracts/entities/guardrails';
import type { Principal } from '@koda/contracts/principal';
import type { ToolClass } from '@koda/contracts/entities/tool';
import type { WriteTx } from '../../db';
import type { Decision, RaiseApprovalInput } from '../ports';

/**
 * Ports of the approvals part of package A (L09 §4.1, §5.8). The run transitions are S's
 * (`RunTransitions`), the tool-call side is T's pipeline, the re-decision of Retry is G's
 * `decide` through T, rules are G's `RuleStore`. Each is faked in `testing.ts` until compose
 * wires the real one.
 */

// ---------------------------------------------------------------------------------------------
// Offered

/**
 * What `raise` accepts: the frozen `RaiseApprovalInput` of `guardrails/ports.ts` plus the card
 * fields the pipeline knows (all optional, so the frozen input is accepted unchanged).
 */
export interface ApprovalRequest extends RaiseApprovalInput {
  toolName?: string | null;
  classes?: readonly ToolClass[];
  /** Redacted, ≤ 512 chars (the full URL for `tainted_new_url`). */
  target?: string | null;
  alwaysOffered?: boolean;
  proposedRule?: RuleFields | null;
  /** "Allow for this session" is a possible answer. Only an attended `tool` approval has it. */
  sessionOffered?: boolean;
  messageId?: string | null;
  /** `outcome_unknown`: `run_again` is offered only for `executor = koda` on a live run. */
  runAgain?: boolean;
  /** Review of a confined command's output. No tool or run is waiting for the answer. */
  postCommand?: true;
  /**
   * Only the person at this computer may answer, whatever the kind allows (L23 §5.5). It can only
   * narrow: left out, the kind decides.
   */
  answerableBy?: 'local-desktop';
  /** A run on a host asked (L24b §5.19). Its own Core waits, and the mirror here does not. */
  hostCall?: true;
  /** Private subject of the approval (L09 §2.2), preserved on retry. */
  subjectRef?: string | null;
  /** `remote_call`: the device that made the call. */
  requestingDeviceId?: string;
}

// ---------------------------------------------------------------------------------------------
// Needed

/** The run columns approvals read (L06 §2.3), as S's run store answers them. */
export interface RunFacts {
  id: string;
  rootRunId: string;
  sessionId: string;
  conversationId: string;
  agentId: string;
  unattended: boolean;
  runtime: 'native' | 'external';
  /** `runs.status` and `hold_reason` (L06 §4.1, §4.2). */
  status: string;
  holdReason: string | null;
}

/** How an answered approval moves its run (L06 rows 9–11, 23, 23a). */
export type AnswerEffect = 'resume' | 'stop';

/** S: the run transitions approvals trigger, each in the caller's transaction. */
export interface ApprovalRuns {
  facts(runId: string): RunFacts | undefined;
  /** Rows 12, 12a, 12c: a blocking approval of the run expired. */
  expired(runId: string, approval: { id: string; kind: ApprovalKind }, tx: WriteTx): void;
  /** Rows 9, 10, 11, 23, 23a: a blocking approval was answered. */
  answered(
    runId: string,
    approval: { id: string; kind: ApprovalKind; answer: ApprovalAnswer },
    effect: AnswerEffect,
    tx: WriteTx,
  ): void;
  /** Row 13 (native) and 13a (external): `waiting_approval` for a new approval, else queued head. */
  retried(
    runId: string,
    outcome: { kind: 'waiting_approval'; approvalId: string } | { kind: 'queued' },
    tx: WriteTx,
  ): void;
  /** Row 14: queued (head) with the denial delivered. */
  continuedWithout(runId: string, approvalId: string, tx: WriteTx): void;
}

/** Why a waiting call is denied (`guardrail.denied` params to the model). */
export type CallDenial =
  /** Retry ran `decide` again and it denied (§5.8.2 item 6). */
  | 'policy'
  | 'approval_expired'
  | 'user_denied'
  | 'superseded'
  | 'kill_switch'
  | 'run_stopped'
  | 'agent_deleted'
  | 'core_restart';

/** The tool call an approval waits on, as T's `tool_calls` row answers it (L08 §2.2). */
export interface CallInfo {
  status: string;
  argsDigest: string;
  executor: 'koda' | 'runtime';
  classes: readonly ToolClass[];
}

/** T: the call side of an approval (L08 §5.3 step 5). */
export interface ApprovalCalls {
  info(stepId: string): CallInfo | undefined;
  /** The waiting call runs (`allow-once`, `always-allow`) or is denied, in `tx`. */
  settle(
    stepId: string,
    outcome: { kind: 'allow' } | { kind: 'deny'; reason: CallDenial },
    tx: WriteTx,
  ): void;
  /** `outcome_unknown` answers (`happened`, `run_again`, `skip`), L06 §6.2. */
  resolveUnknown(stepId: string, resolution: 'happened' | 'run_again' | 'skip', tx: WriteTx): void;
  /** G's `decide` for the stored call with the current state (Retry, §5.8.2 item 6). */
  decideAgain(stepId: string): Decision | undefined;
}

/** A rule prepared through the covered-write protocol, committed in the answer's transaction. */
export interface PreparedRule {
  commit(tx: WriteTx): string;
}

/** G: "Always allow" creates a rule (§5.8.2 item 5); a device's rule is `pending_confirmation`. */
export interface ApprovalRules {
  /** `null` when the rule cannot be signed now (vault not `unlocked`, anchor unavailable). */
  prepare(input: {
    rule: RuleFields;
    approvalId: string;
    principal: Principal;
    status: 'active' | 'pending_confirmation';
  }): Promise<PreparedRule | null>;
}

/** S: the session log lines of an approval (L06 §3.4 `approval.requested` / `resolved`). */
export interface ApprovalLog {
  append(
    sessionId: string,
    event:
      | { type: 'approval.requested'; approvalId: string; runId?: string }
      | { type: 'approval.resolved'; approvalId: string },
    tx: WriteTx,
  ): void;
}

/** Whether the vault is `unlocked` (L03 §4.1); "Always allow" saves no rule otherwise. */
export interface VaultGate {
  unlocked(): boolean;
}

/** The kill switch as approvals read it (§5.16: Retry / Continue refused while engaged). */
export interface KillState {
  isEngaged(): boolean;
}

/** A's budgets: `extend` adds the run limit again to the root run (§5.13). */
export interface BudgetExtension {
  extendRun(run: { rootRunId: string; agentId: string }, tx: WriteTx): void;
}

/** What resolves a pending approval besides an answer (§4.1). */
export type CancelReason = Extract<
  ResolutionReason,
  'superseded' | 'run_stopped' | 'kill_switch' | 'agent_deleted' | 'core_restart'
>;

/** The reasons that may appear on a Retry grant (§5.8.2 item 7). */
export type GrantReasons = readonly ReasonCode[];

/** Card rows, re-exported for the producers. */
export type { ApprovalDetails };
