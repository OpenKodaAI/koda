import type { MessageBlockEntity } from '@koda/contracts/entities/message-blocks';
import type { BlockSource } from '../artifacts';
import type { ApprovalAnswer } from '@koda/contracts/entities/approval';
import type { SessionEventType } from '@koda/contracts/entities/session-events';
import type { ToolCallState, ToolClass, ToolDefinitionView } from '@koda/contracts/entities/tool';
import type { Buffer } from 'node:buffer';
import type { WriteTx } from '../db';
import type {
  Approvals,
  Decision,
  DecisionInput,
  ToolFacts,
  GuardrailsService,
  RaiseApprovalInput,
} from '../guardrails';
import type { RuleFields } from '@koda/contracts/entities/guardrails';
import type { Workspace } from '../workspace';

/**
 * Ports of the tools module (L08). Frozen at the M3 contract freeze as names and the
 * cross-package methods below; T (registry, pipeline, files, shell) and U (web, ui, secret tools)
 * add methods but do not rename or remove what other packages consume.
 */

// ---------------------------------------------------------------------------------------------
// Offered

/** One model-requested call, after the provider's id is attached (L08 §5.3 step 1). */
export interface ToolCallRequest {
  /** Core-only authorization. Never accepted from a model or renderer. */
  app?: { target: DynamicToolTarget; check(): void };
  /** Issued only by the run driver for the fresh step of an expired approval. */
  retry?: { from: string; stepId: string; binding: string | undefined };
  runId: string;
  stepId: string;
  sessionId: string;
  agentId: string;
  toolName: string;
  providerCallId: string | null;
  args: unknown;
}

/** No context is the local settings inventory. A session may have no active run. */
export interface DynamicToolContext {
  /** Internal count and token projection. No model or renderer receives these definitions. */
  sessionTotals?: boolean;
  /** Supplied only by the authorized MCP frame path. */
  appServerId?: string;
  agentId: string;
  sessionId?: string;
  runId?: string;
}

/** Derived from approved metadata, including catalogue and user raises. */
export interface DynamicToolDefinition {
  name: string;
  origin: 'mcp' | 'integration';
  originRef: string;
  description: string;
  inputSchema: Record<string, unknown>;
  hash: string;
  declared: readonly ToolClass[];
  defaults: readonly ToolClass[];
  timeoutMs: number;
  tokenEstimate: number;
  /** On a host: the desktop makes the call, so an end without an answer is unknown (L08 §5.10). */
  homeCall?: true;
  integration?: ToolFacts['integration'];
}

export interface DynamicToolTarget {
  serverId: string | null;
  configHash: string;
  accountId: string | null;
}

/** Discovery and routing are synchronous and acquire no leases. Only execute may start a server. */
export type EffectiveToolDefinition = DynamicToolDefinition & { effectiveClasses: ToolClass[] };

export interface DynamicToolSource {
  list(ctx?: DynamicToolContext): readonly DynamicToolDefinition[];
  lookup(name: string, ctx?: DynamicToolContext): DynamicToolDefinition | undefined;
  visible?(ctx: DynamicToolContext): readonly ToolClass[];
  target(def: DynamicToolDefinition, call: ToolCallRequest): DynamicToolTarget;
  classify?(
    def: EffectiveToolDefinition,
    target: DynamicToolTarget,
    call: ToolCallRequest,
  ): Promise<readonly ToolClass[]>;
  execute(
    def: EffectiveToolDefinition,
    target: DynamicToolTarget,
    call: ToolCallRequest,
    signal: AbortSignal,
  ): Promise<{ text: string; isError?: boolean; blocks?: MessageBlockEntity[] }>;
}

export interface ToolCallOutcome {
  blocks?: MessageBlockEntity[];
  status: ToolCallState;
  /** What goes back to the model (enveloped, truncated, redacted). */
  modelResult: string;
  errorCode: string | null;
}

/** A definition as the model receives it (N hands it to the provider adapter). */
export interface ModelToolDefinition {
  name: string;
  description: string;
  inputSchema: Record<string, unknown>;
}

/** T: the registry (L08 §2.1, §5.1). U registers its tools through it. */
export interface ToolRegistry {
  list(): readonly ToolDefinitionView[];
  /** The definitions a run's model sees (deferral and guardrail visibility applied). */
  definitionsFor(runId: string, visible: readonly ToolClass[]): readonly ToolDefinitionView[];
}

/** T: the pipeline of L08 §5.3 (validate, classify, decide, persist, execute, truncate, envelope). */
export interface ToolPipeline {
  run(call: ToolCallRequest, signal: AbortSignal): Promise<ToolCallOutcome>;
}

/**
 * The exact arguments of a recorded call, for replay (`run_again`, Retry, a resumed approval;
 * L08 §5.6 "Replay", adv-m3 round 2 tools N7): `args_json` is redacted (and `{truncated:true}`
 * above 64 KB), so the pipeline keeps the exact validated args sealed under the vault, bound to
 * the step. `unavailable`: the vault is locked (`vault.locked`) or the sealed args are gone
 * (`vault.unreadable`); the call is never replayed with other arguments.
 */
export type ReplayArgs =
  | { kind: 'ok'; args: Record<string, unknown>; binding?: string }
  | { kind: 'unavailable'; code: 'vault.locked' | 'vault.unreadable' };

/** M: sealing of a call's exact args (L03 §5.1 "Bound values"); faked in tests. */
export interface ToolArgsSealer {
  /** `null` when nothing can be sealed now (no vault, or locked). */
  seal(stepId: string, exactJson: string): { keyId: string; sealed: Buffer } | null;
  open(
    stepId: string,
    sealed: { keyId: string; sealed: Buffer },
  ): { kind: 'ok'; json: string } | { kind: 'locked' } | { kind: 'gone' };
}

/** U: pending `ask_user` / `request_decision` requests (L08 §2.5). */
export interface AgentInputs {
  cancelForRun(runId: string, tx: WriteTx): number;
}

/** Why the signal handed to the pipeline fired (`AbortSignal.reason`); anything else is `stop`. */
export type AbortCause = 'stop' | 'kill' | 'quit' | 'drain';

// ---------------------------------------------------------------------------------------------
// Consumed (each faked in `testing.ts` until its package lands)

/** S: the session log and the step rows (L06 §2.3, §3.4). */
export interface ToolSessionLog {
  recordBlocks?(
    tx: WriteTx,
    call: Pick<ToolCallRequest, 'runId' | 'sessionId' | 'stepId' | 'agentId'>,
    blocks: readonly MessageBlockEntity[],
  ): void;
  /** L07 §2. Commit the model-facing result with its terminal state, before later calls run. */
  recordResult?(tx: WriteTx, stepId: string, text: string): void;
  /** Preserve even the envelope ID on an idempotent return. */
  recordedResult?(stepId: string): string | undefined;
  /** Creates the `steps` row (kind `tool`) in the transaction of `tool.requested`. */
  openToolStep(
    tx: WriteTx,
    step: { runId: string; sessionId: string; stepId: string; mcpApp?: true },
  ): void;
  /** `steps.status` is a copy of `tool_calls.status`, written in the same transaction. */
  setStepStatus(tx: WriteTx, stepId: string, status: ToolCallState, endedAt: number | null): void;
  append(
    tx: WriteTx,
    event: {
      sessionId: string;
      runId: string;
      stepId: string | null;
      type: SessionEventType;
      payload: Record<string, unknown>;
    },
  ): void;
  /** Ephemeral `tool.output` delta on `sessions.events` (never persisted; already redacted). */
  publishOutput(sessionId: string, stepId: string, text: string): void;
}

/** G: the decision (L09 §5.2) and the shell argv classes (L09 §5.7.3). */
export interface ToolGuardrails {
  decide(input: DecisionInput): Decision;
  recordDecision: GuardrailsService['recordDecision'];
  /** Classes of one shell line (`read` or `execute`, `network`, `write` for redirects). */
  shellClasses(command: string, platform?: 'posix' | 'win32'): readonly ToolClass[];
}

/** G: session taint (L09 §5.15) as the pipeline updates it (requested of G in T's report). */
export interface ToolTaint {
  /** The session read untrusted content (step 7: an enveloped result). */
  recordUntrusted(
    tx: WriteTx,
    input: { sessionId: string; runId: string; source: string; origin: string | null },
  ): void;
  /** A `tainted_files` mark matches this file of this computer or of a host (L09 §5.15). */
  fileTainted(realPath: string, sha256: string, hostId: string | null): boolean;
  /**
   * A file tool wrote this file (L09 §5.15 effect 5): G marks it when the session is tainted
   * and drops a stale mark otherwise (adv-m3 guardrails #13). Optional for test ports.
   */
  fileWritten?(input: {
    sessionId: string;
    runId: string;
    hostId: string | null;
    realPath: string;
    sha256: string;
  }): void;
  /** Completed rename. The destination may be a directory of marked files. */
  pathMoved?(input: {
    runId: string;
    from: string;
    to: string;
    /** Where both paths are. */
    workspace: Workspace;
  }): Promise<void>;
}

/** A: raising approvals (frozen `Approvals`) and waiting for the answer (requested of A). */
export interface ToolApprovals extends Approvals {
  /**
   * The card fields G's decision gives (§5.8.2): the tool, its classes and target, and whether
   * "Always allow" is offered with the rule it would create, or "Allow for this session" (A's `ApprovalRequest`).
   */
  raise(
    input: RaiseApprovalInput & {
      toolName?: string | null;
      classes?: readonly ToolClass[];
      target?: string | null;
      alwaysOffered?: boolean;
      proposedRule?: RuleFields | null;
      sessionOffered?: boolean;
    },
    tx: WriteTx,
  ): { approvalId: string };
  /** Resolves with the answer, `expired`, or `cancelled` (run stopped, kill switch, supersede). */
  wait(approvalId: string, signal: AbortSignal): Promise<ApprovalAnswer | 'expired' | 'cancelled'>;
}

export type ToolPermissionRow = {
  name: string;
  classes: string;
  classes_override: string | null;
  enabled: number;
  origin?: string;
};

export type ToolPermission = { classesOverride: string | null; enabled: number };

/** M: the covered-write protocol for `tool_definitions` (L03 §5.14). */
export interface ToolCoveredWrites {
  /** Signal the absence of a definition whose signed version still exists. */
  checkMissing?(): void;
  vaultUnlocked(): boolean;
  prepare(change: {
    table: 'tool_definitions';
    key: string;
    values: Record<string, unknown>;
  }): Promise<unknown>;
  rowMac(tx: WriteTx, key: string, canonical: Buffer, ticket: unknown): void;
  /** A narrowing while locked goes to L03's overlay and takes effect at once. */
  narrow(tx: WriteTx, key: string, column: 'classes_override' | 'enabled', value: string): void;
  /** Overlay values not merged yet, read with the row. */
  overlay(key: string): { classesOverride?: string; enabled?: string } | null;
  /**
   * M's verified read (adv-m3 tools #2): the row's covered values as decisions may use them —
   * overlay applied, MAC and version verified, else the narrower of found, default and the last
   * verified value. `null`: revoked (read as disabled). Absent in tests without a row MAC.
   */
  effective?(row: ToolPermissionRow): ToolPermission | null;
  /** One inventory after availability callbacks. Same order and null semantics as effective. */
  effectiveMany?(rows: readonly ToolPermissionRow[]): (ToolPermission | null)[];
}

/** L14 blobs as the result store uses them (storage's `Blobs` adapted in compose). */
export interface ToolBlobs {
  put(bytes: Uint8Array, owner: { kind: 'tool_result'; id: string }): Promise<{ id: string }>;
  size(id: string): number | null;
  read(id: string, offset: number, length: number): Promise<Uint8Array>;
}

/** G (paths, L09 §5.9 steps 1–3) and the session's execution target, per run. */
export interface ResolvedPath {
  /** Realpath (deepest existing ancestor plus the rest). */
  real: string;
  /** Inside a scope root; reads outside every root taint (L08 §5.5). */
  inRoots: boolean;
}

/**
 * S: preimage checkpoints of the run's file writes (L06 §2.6, §5.13), so a rewind with `restore`
 * can put the files back. File tools call `before` ahead of a write to a realpath and `after` once
 * it is done; both are no-ops for anything but a regular file (or an absent path).
 */
export interface ToolCheckpoints {
  /** The content before the run's first write to `path` (its absence, when it did not exist). */
  before(runId: string, path: string): Promise<void>;
  /** The content's sha256 after the run's write (absent: the path is gone). */
  after(runId: string, path: string): Promise<void>;
}

export interface ToolScope {
  renderArtifact?: {
    select(id: string): string | undefined;
    read(id: string, limit?: number): Promise<BlockSource>;
  };
  /** Absent: the scope records no checkpoints (a host target, a test scope). */
  checkpoints?: ToolCheckpoints;
  workingRoot: string;
  /** The run temp dir (child `TMPDIR`). */
  tempDir: string;
  hostId: string | null;
  workspace: Workspace;
  /** The shell of another computer. Without it, that of this one. */
  shell?: { platform: 'posix' | 'win32'; argv(command: string): string[] };
  resolvePath(path: string, access: 'read' | 'write'): Promise<ResolvedPath>;
  /**
   * Which files a tool that reads many leaves out: the sensitive ones without a read rule at this
   * moment (L09 §5.2 step 18). Without it, every sensitive file.
   */
  leavesOut?(): (real: string) => boolean;
}

export interface ToolScopes {
  /** The signal ends the wait for a host that is away. */
  forRun(
    runId: string,
    sessionId: string,
    agentId: string,
    signal?: AbortSignal,
  ): Promise<ToolScope>;
}
