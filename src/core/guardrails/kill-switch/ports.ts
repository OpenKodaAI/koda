import type { GuardrailsState } from '@koda/contracts/entities/guardrails';
import type { BridgeParams, BridgeResult, CoreToMainMethod } from '@koda/contracts/host-bridge';
import type { WriteTx } from '../../db';

/**
 * Ports of the kill switch (L09 §4.2, §5.16). Engaging pauses every non-terminal run (S, L06 rows
 * 19 and 19a), cancels pending approvals except `outcome_unknown` (A's approvals), and aborts the
 * work in flight (T's calls and their process groups, P's background jobs, external runtimes).
 */

export type { CoveredWrites, CoveredTicket, VaultGate } from './covered';

/** S: rows 19 and 19a — every `running`, `waiting_*`, `queued` and `held` run → `paused`. */
export interface KillSwitchRuns {
  pauseAll(tx: WriteTx): void;
}

/** A's approvals: the cancel pass that runs first (`kill_switch`, every kind but `outcome_unknown`). */
export interface KillSwitchApprovals {
  cancel(scope: { all: true }, reason: 'kill_switch', tx: WriteTx): string[];
}

/**
 * T, P and N: abort in-flight tool calls and kill their process groups, kill background jobs and
 * external runtimes (L08 §4.1 decides `cancelled` or `unknown` per call; the `outcome_unknown`
 * approvals those aborts raise are created after the cancel pass, core4#19).
 */
export interface InFlightWork {
  abortAll(): void;
}

/** P: the sandbox rows of `guardrails.state` (§5.10). */
export interface SandboxStates {
  list(): GuardrailsState['sandbox'];
}

/** M: the integrity block of `guardrails.state` (§5.19). */
export interface IntegrityStates {
  state(): GuardrailsState['integrity'];
}

/** The Core → main calls the kill switch makes (L01 §3.6). Structurally the API's `HostBridge`. */
export interface KillSwitchBridge {
  call<M extends CoreToMainMethod>(method: M, params: BridgeParams<M>): Promise<BridgeResult<M>>;
}
