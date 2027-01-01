import type { EffortLevel, PermissionMode } from '@koda/contracts/entities/common';
import type { HoldReason, RunLiveFacts, RunState, RunView } from '@koda/contracts/entities/session';
import type { MessageBlockEntity } from '@koda/contracts/entities/message-blocks';
import type { SessionEventType } from '@koda/contracts/entities/session-events';
import type { Principal } from '@koda/contracts/principal';
import type { WriteTx } from '../../db';

/**
 * Ports of the M3 half of the engine (L06 §2–§6, package S): offered to the run driver (N),
 * guardrails (G, A), agents (L10), live status (L) and recovery (V); consumed from G, A, T,
 * provider-net, settings and agents. Re-exported by `engine/ports.ts`.
 */

// ---------------------------------------------------------------------------------------------
// Offered

/** One event to append to a session's log (L06 §2.4, §3.4). */
export interface AppendInput {
  type: SessionEventType;
  payload: Record<string, unknown>;
  principal: Principal;
  runId?: string | null;
  stepId?: string | null;
  messageId?: string | null;
}

/** A persisted event, as read back (upcast to the current version). */
export interface StoredEvent {
  sessionId: string;
  seq: number;
  type: SessionEventType;
  v: number;
  at: number;
  principal: string;
  runId: string | null;
  stepId: string | null;
  messageId: string | null;
  payload: Record<string, unknown>;
  /** The payload was scrubbed by a message deletion (L06 §5.16.1). */
  tombstone: boolean;
}

/** The append-only log (L06 §2.4): per-session `seq`, 64 KB payload cap, projector in the same tx. */
export interface SessionLog {
  append(tx: WriteTx, sessionId: string, input: AppendInput): StoredEvent;
  /** Persisted events with `seq > afterSeq`, oldest first, at most `limit`. */
  read(sessionId: string, afterSeq: number, limit: number): StoredEvent[];
  lastSeq(sessionId: string): number;
}

/** L06 §3.1 `SessionEventsRead` (L10's activity projection reads it). */
export interface SessionEventsRead {
  toolFinished(
    runId: string,
  ): { stepId: string; toolName: string; classes: string[]; at: number }[];
}

/** The run state machine (L06 §4.1) as callers outside the engine drive it. */
export type RunEventName =
  | 'enqueue'
  | 'dispatch'
  | 'clear'
  | 'approval_requested'
  | 'unknown_raised'
  | 'limit_reached'
  | 'input_requested'
  | 'answered'
  | 'budget_stop'
  | 'approval_expired'
  | 'input_expired'
  | 'unknown_expired'
  | 'retry'
  | 'retry_lost'
  | 'continue_without'
  | 'steer'
  | 'pause'
  | 'step_boundary'
  | 'kill'
  | 'unknown_resolved'
  | 'resume'
  | 'stop'
  | 'final'
  | 'error'
  | 'usage_limit'
  | 'budget_run'
  | 'budget_hold'
  | 'budget_clear'
  | 'model_switched'
  | 'condition'
  | 'home_deferred'
  | 'quit'
  | 'boot_found'
  | 'cli_exit'
  /** Stop on a worker's card: the run stays resumable (L19 §4.1). */
  | 'worker_stop';

/** What a transition takes beyond the run row: facts the guards of §4.1 read. */
export interface TransitionFacts {
  holdReason?: HoldReason;
  holdUntil?: number | null;
  errorCode?: string;
  errorParams?: Record<string, string | number>;
  /** `approval_expired` / `retry` / `continue_without`: the approval's kind (L09). */
  approvalKind?: string;
  /** A slot is free for this run (rows 9, 10). */
  slotFree?: boolean;
  /** An `outcome_unknown` approval of the run is pending (row 16, 16a). */
  unknownPending?: boolean;
  /** The steer may join the head (§5.5; false from a device above `auto-edit`, row 16b). */
  steerMayJoin?: boolean;
  /** The request a paused run waits on is still open (row 20). */
  requestOpen?: boolean;
  /** `cli_exit`: first exit in the run and the handle is resumable (row 36). */
  resumable?: boolean;
  /**
   * Into `interrupted`: whether §6.1 step 7 re-queues the run (the `run.interrupted` payload's
   * `autoResume`, L25: no inbox item when true). Boot recovery passes the policy's verdict.
   */
  autoResume?: boolean;
}

export interface TransitionResult {
  runId: string;
  from: RunState;
  to: RunState;
  /** The §4.1 row that applied; `null` when a system event matched none (no change). */
  row: string | null;
}

/** L06 §4.1 offered to N, A and V: a system event that matches no row changes nothing. */
export interface RunTransitions {
  apply(
    runId: string,
    event: RunEventName,
    principal: Principal,
    facts?: TransitionFacts,
    tx?: WriteTx,
  ): TransitionResult;
}

/** Reads of the run table (L06 §2.3, §3.1). */
export interface RunStore {
  view(runId: string): RunView | undefined;
  nonTerminal(conversationId: string): RunView[];
}

/** L06 §5.4: called on every run state change and every 5 s. */
export interface Scheduler {
  /** One pass now: dispatches or holds every session head; returns the ids dispatched. */
  pass(): string[];
  /** Schedules a pass soon (coalesced). */
  poke(): void;
  start(): void;
  stop(): void;
}

/** What the run driver (N) writes into a run's agent message (L06 §5.1, §5.15). */
export interface MessageWriter {
  /** A new agent message for the run (a retry's first message supersedes the old one, §5.7). */
  startAgentMessage(runId: string, agentId: string): string;
  /** Streamed text of the open block; `channel` other than `text` is forwarded live only. */
  delta(messageId: string, channel: 'text' | 'reasoning' | 'tool_args', text: string): void;
  /** Closes the open text block (if any) and appends a non-streaming block. */
  appendBlock(messageId: string, block: MessageBlockEntity): number;
  /** Replaces a block in place (`message.block_updated`, decision resolved, plan updated). */
  updateBlock(messageId: string, index: number, block: MessageBlockEntity, by: string): void;
  /**
   * The end of a model step (L07 §5.1 section 12, adv-m3 renderer #5): closes the open text block
   * in `tx`, so the next step's text starts a block of its own, and returns how many blocks the
   * message has (`steps.blocks_end`), including after a stop. Only a missing message returns null.
   */
  endStep(tx: WriteTx, messageId: string): number | null;
  /** Restart just the current attempt at its original block and offset zero (L04 AC 42). */
  discardAttempt(tx: WriteTx, messageId: string, fromIndex: number): void;
  /** Closes the open block, deletes the message's snapshots and appends `message.completed`. */
  complete(messageId: string, status: 'complete' | 'stopped' | 'failed' | 'steered'): void;
}

/** L06 §5.14: run facts behind L10's mood. */
export interface LiveFacts {
  forAgent(agentId: string): RunLiveFacts[];
  /** The runs of many agents in one statement; an agent without any is absent. */
  forAgents(agentIds: readonly string[]): ReadonlyMap<string, RunLiveFacts[]>;
}

/** L10 §4.1: archive and deletion include queued, held and resumable runs. */
export interface EngineRunControl {
  activeRuns(agentId: string): number;
  cancelRuns(agentId: string, tx?: WriteTx): void;
}

/** L06 §3.1 `RunRegistry`: paths the agent's non-terminal runs hold open. */
export interface RunRegistry {
  hold(runId: string, path: string): void;
  release(runId: string, path: string): void;
  pathsHeldOpen(agentId: string): string[];
}

/** L06 §2.6, §5.13: preimage checkpoints (file tools record; rewind restores). */
export interface CheckpointStore {
  /** Records the preimage of `path` before the run's first write to it (idempotent per path). */
  recordPreimage(
    tx: WriteTx,
    input: { runId: string; path: string; blobId: string | null; mode: number | null },
  ): void;
  /** The content's sha256 after the run's last write (null when the run deleted the path). */
  recordAfter(tx: WriteTx, input: { runId: string; path: string; sha256: string | null }): void;
}

// ---------------------------------------------------------------------------------------------
// Consumed

/** What the run side reads about an agent (L10 directory plus `task_limit`, `effort`). */
export interface RunAgent {
  id: string;
  name: string;
  state: 'active' | 'paused' | 'archived';
  taskLimit: number;
  providerConnectionId: string | null;
  modelId: string | null;
  effort: EffortLevel;
  permissionMode: PermissionMode;
}

export interface RunAgentDirectory {
  get(agentId: string): RunAgent | undefined;
  /** The non-archived agent a `@handle` mention names (case-insensitive name match), if any. */
  find(handle: string): RunAgent | undefined;
}

/** A (L09 §5.16). Absent until A is composed: never engaged. */
export interface KillSwitchRead {
  isEngaged(): boolean;
}

/** G (L09 §4.3): copy a session's taint into a new one in the same transaction (R56). */
export interface TaintSeed {
  state?(sessionId: string): 'clean' | 'exposed' | 'tainted';
  raise?(sessionId: string, level: 'exposed' | 'tainted', source: string, tx: WriteTx): void;
  seed(fromSessionId: string, toSessionId: string, tx: WriteTx): void;
}

/** L04 `max_concurrent_runs` per provider connection (§5.4; default 4, CLI 2), and hosts. */
export interface ConnectionLimits {
  maxConcurrentRuns(connectionId: string): number;
  /** Runs at once on an SSH host (L24b §2.1). */
  maxOnHost?(hostId: string): number;
}

/** Settings the run side reads (L26 `runs.globalLimit`). */
export interface RunSettings {
  globalLimit(): number;
  /**
   * L26 `runs.autoResume` (`off` | `safe`), read when a quit interrupts a run so `run.interrupted`
   * can say whether the next boot will re-queue it (L06 §6.1 step 7). Absent = `safe`.
   */
  autoResume?(): 'off' | 'safe';
}

/**
 * Hold conditions owned by other modules (L06 §4.2): the reason that blocks dispatching this run
 * now (vault locked → `credentials`, disk critical → `storage`, budget, offline, usage window), or
 * null. Absent = no condition.
 */
export interface HoldProbe {
  blocking(run: { id: string; agentId: string; providerConnectionId: string }): HoldReason | null;
}

/** N: starts driving a dispatched run, and aborts one that stops (L06 §5.5). */
export interface RunDriverPort {
  start(runId: string): void;
  abort(runId: string, reason: 'stop' | 'kill' | 'quit'): void;
}

/** Where `conversations.export` writes its Markdown (L06 §5.16); returns the file path. */
export interface ExportTarget {
  write(fileName: string, content: string): Promise<string>;
}

/**
 * L25 (S2): the message index of `messages.search` (L06 §3.1): messages of one conversation whose
 * body matches `q`, with snippet and ranges. Absent (unit tests) = a scan of `messages.text`.
 */
export interface MessageIndex {
  matches(
    conversationId: string,
    q: string,
    limit: number,
  ): Promise<readonly { messageId: string; snippet: string; ranges: [number, number][] }[]>;
}

/** T/S2 (L06 §5.13): the workspace side of a preimage restore. */
export interface RewindFiles {
  /** sha256 of the path's current content, null when absent. */
  currentSha256(path: string): Promise<string | null>;
  /** Restores only the reviewed bytes (or reviewed absence). A null preimage moves the file to trash. */
  restore(
    path: string,
    blobId: string | null,
    mode: number | null,
    reviewedSha256: string | null,
  ): Promise<void>;
}
