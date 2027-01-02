import type {
  ApprovalAnswer,
  ApprovalDetails,
  ApprovalKind,
} from '@koda/contracts/entities/approval';
import type {
  EffectiveMode,
  EnforcementView,
  ReasonCode,
  RuleFields,
  TaintState,
} from '@koda/contracts/entities/guardrails';
import type { Principal } from '@koda/contracts/principal';
import type { ToolClass } from '@koda/contracts/entities/tool';
import type { WriteTx } from '../db';
import type { GrantFacts, CallFacts, ComputerFacts } from './decide/types';

/**
 * Ports of the guardrails module (L09). Frozen at the M3 contract freeze as names and the
 * cross-package methods below; G (policy) and A (approvals, budgets, kill switch, limits) add
 * methods but do not rename or remove what other packages consume.
 */

// ---------------------------------------------------------------------------------------------
// Offered

/** One tool call as the pipeline (T) presents it to `decide` (L09 §5.3). */
export interface DecisionInput {
  dispatchRecheck?: true;
  appServerId?: string;
  mcpApp?: true;
  runId: string;
  stepId: string;
  agentId: string;
  sessionId: string;
  toolName: string;
  classes: readonly ToolClass[];
  argsDigest: string;
  /** Transient input for matching. A Retry can carry verified plaintext. Never persist these fields. */
  args: Readonly<Record<string, unknown>>;
  /**
   * G (additive): what the pipeline already knows about the call beyond its args — resolved
   * path targets (§5.9 steps 1–2 done), persistence, a recipient, step 1/2/16/24 facts. Absent
   * fields are derived from `args` (`path`, `command`, `url`) or default to the safe value.
   */
  facts?: DecisionFacts;
  /** How the run was when it made a call that is only decided now (L24b §5.19). The stricter wins. */
  recorded?: { mode: EffectiveMode; unattended: boolean; external: boolean; tainted?: boolean };
}

/**
 * G: optional call facts of `DecisionInput.facts` (see `decide/types.ts` `CallFacts`). T builds
 * them in the prepare step from the `ToolSpec` (adv-m3 guardrails #4); `shell` carries the shell
 * tool's working directory (realpath) and the names of its `env` (#3).
 */
export type DecisionFacts = Partial<
  Omit<CallFacts, 'toolName' | 'classes' | 'command' | 'computer'>
> & {
  /** Asked at each decision: a grant or a taint can come or go while the call waits. */
  computer?: () => ComputerFacts & { ownObservationOnly: boolean };
  command?: CallFacts['command'];
  /**
   * The shell call's command line **as validated**, never redacted (adv-m3 round 2 N1): `decide`
   * judges exactly what runs; only what is stored and shown is redacted.
   */
  shell?: { line?: string; cwd?: string; env?: readonly string[] };
};

export interface Decision {
  /** Core-only facts from this evaluation. They never enter the approval details. */
  audit?: {
    principal: string;
    unattended: boolean;
    classes: readonly ToolClass[];
    recipient?: CallFacts['recipient'];
  };
  decision: 'allow' | 'ask' | 'deny';
  reasonCodes: readonly ReasonCode[];
  effectiveMode: EffectiveMode;
  taint: TaintState;
  ruleId: string | null;
  /** Card rows when `decision = 'ask'`; the pipeline hands them to `Approvals.raise`. */
  details: ApprovalDetails | null;
  /** G (additive): whether "Always allow" may be offered, and the rule it would create. */
  alwaysOffered?: boolean;
  proposedRule?: RuleFields | null;
  /** "Allow for this session" is a possible answer (L23 §5.5). */
  sessionOffered?: boolean;
}

/** G: the synchronous policy (L09 §8: p99 < 1 ms). */
export interface Guardrails {
  decide(input: DecisionInput): Decision;
  /** Classes a run may see at all (X drops tools whose classes are all denied, L08 AC 6). */
  visibleClasses(runId: string): readonly ToolClass[];
  effectiveMode(runId: string): EffectiveMode;
}

/** G: session and file taint (L09 §4.3, §5.15). */
export interface Taint {
  state(sessionId: string): TaintState;
  /** Fork, rewind, handoff and inherit copy the source session's row (R56). */
  seed(fromSessionId: string, toSessionId: string, tx: WriteTx): void;
  markFile(
    input: {
      path: string;
      hostId: string | null;
      sha256: string;
      sessionId: string;
      runId: string;
    },
    tx: WriteTx,
  ): void;
}

/** A: raising and resolving approvals (L09 §5.8). */
export interface RaiseApprovalInput {
  mcpApp?: true;
  kind: ApprovalKind;
  runId: string | null;
  stepId: string | null;
  details: ApprovalDetails;
  options: readonly ApprovalAnswer[];
  reasonCodes: readonly ReasonCode[];
}

export interface Approvals {
  raise(input: RaiseApprovalInput, tx: WriteTx): { approvalId: string };
}

/** A: the kill switch (L09 §5.16). */
export interface KillSwitch {
  isEngaged(): boolean;
}

// ---------------------------------------------------------------------------------------------
// G: consumed (adapters in `api/compose/guardrails.ts`)

/** Covered-row integrity over M's vault (L03 §5.14, L09 §5.19). Fails closed. */
export interface CoveredRows {
  unlocked(): boolean;
  /** Prepares a covered write; rejects (`vault.locked`) when the vault cannot sign. */
  prepare(changes: readonly CoveredRowChange[]): Promise<unknown>;
  /** The MAC of a row's canonical bytes inside the write's transaction. */
  sign(table: string, key: string, canonical: Buffer, tx: WriteTx, ticket: unknown): string;
  /** False on a bad MAC and whenever verification is unavailable. */
  verify(table: string, key: string, canonical: Buffer, mac: string): boolean;
  /** Commits a ticket whose changes sign no row (deletes only) inside the write (M `applyCovered`). */
  apply(tx: WriteTx, ticket: unknown): void;
  /** A revocation recorded in the overlay while locked (M `revokeCovered`, §5.14 item 1). */
  revoke(tx: WriteTx, table: string, key: string, by: Principal): void;
  /**
   * Rows verified or signed earlier and deleted since (adv-m3 round 2 tools N9), at their last
   * verified covered values plus the key: a deleted `ask` rule or budget keeps applying until the
   * load restores it. Absent in unit tests.
   */
  missing?(table: string): Record<string, string | number | null>[];
}

export interface CoveredRowChange {
  table: string;
  key: string;
  op: 'insert' | 'update' | 'delete';
  values?: Record<string, unknown>;
}

/** What `decide` needs about a run or a session's next run (owners: S, agents, L20). */
export interface RunPolicyFacts {
  runtimeMax?: EffectiveMode;
  recheckStepId?: string;
  conversationId?: string;
  runId: string | null;
  rootRunId: string | null;
  sessionId: string;
  agentId: string;
  unattended: boolean;
  principal: string;
  instructionSource: 'owner' | 'agent' | 'external';
  conversationMode: EffectiveMode;
  agentMode: EffectiveMode;
  agentMacValid: boolean;
  delegationCap: EffectiveMode | null;
  originModeCap: EffectiveMode | null;
  runtime: string;
  hostId: string | null;
  flags: { send: boolean; spend: boolean; delete: boolean; publish: boolean };
  restrictToOutputDir: boolean;
  outputDir: string;
  extraDirs: readonly { path: string; access: 'read' | 'write' }[];
  /** Coding sessions: the worktree (read/write) and its repository root (read). */
  worktree: string | null;
  worktreeId?: string;
  repoRoot: string | null;
  tempDir: string | null;
  /** Whatever its session says: it asks from a computer that this one does not trust (§5.20). */
  tainted?: boolean;
  /** The automation this run belongs to, with the URLs a person wrote in its instruction. */
  automation?: { id: string; urls: readonly string[] };
}

export interface RunFactsSource {
  forRun(runId: string): RunPolicyFacts | null;
  /** The facts a dry run (`explain`) of the session's next run would use. */
  forSession(sessionId: string, agentId?: string): RunPolicyFacts | null;
  /** The agent's runtime (`native` when none); undefined for an unknown agent. */
  agentRuntime(agentId: string): string | undefined;
}

export interface IntegrationDecision {
  grant: GrantFacts;
  classes: readonly ToolClass[];
  externalRead?: boolean;
  replyInPlace?: boolean;
  /** An agent behind the run has no grant of its own for the account (step 24, L19 §5.4). */
  borrowed?: boolean;
  recipient?: CallFacts['recipient'];
  urls?: readonly string[];
  /** A payload this version knows whole: no hidden link, and only files that the run wrote. */
  plain?: boolean;
}
export interface ToolFacts {
  integration?(
    args: Readonly<Record<string, unknown>>,
    run: RunPolicyFacts,
    stepId?: string,
  ): IntegrationDecision | null;

  /** The spec's persistence (L08 §2.1), for calls decided without T's facts (a retry). */
  persistence?: 'memory' | 'skill' | 'routine' | 'instructions' | null;
  /** Everything that the call would write, for its card. It never weighs in the decision. */
  about?(args: unknown): ApprovalDetails['rows'];
  /** A native file tool (`group: 'files'`): steps 4 and 17 apply. */
  fileTool?: boolean;
  /** An action of a page or a screen. Decided without its facts, it asks each time (L23 §5.5). */
  computer?: boolean;
  /** Nested local and remote reads when the pipeline has no prepared facts. */
  readTargets?(input: unknown): { paths: readonly string[]; urls: readonly string[] };
}

/** The registry's classes of a tool (T, L08 §5.3 step 2). */
export interface ToolClassesSource {
  lookup(
    toolName: string,
    owner?: RunPolicyFacts,
    appServerId?: string,
  ):
    | (ToolFacts & {
        classes: readonly ToolClass[];
        dynamicClasses: boolean;
      })
    | null;
}

/** Facts of other packages `decide` reads every call (each defaults to the safe value). */
export interface PolicyEnvironment {
  runtimeEnforcement?(
    agentId: string,
    hostId?: string,
    sessionId?: string,
  ): EnforcementView | undefined;
  killEngaged(): boolean;
  /**
   * P: whether the sandbox is required and active for a target, its `allowUnsandboxed` switch,
   * and whether the target is acknowledged (§5.10: until then, without an active sandbox, every
   * mode is capped at `auto-edit`, on Windows too; adv-m3 guardrails #5).
   */
  sandbox(hostId: string | null): {
    required: boolean;
    active: boolean;
    allowUnsandboxed: boolean;
    acknowledged: boolean;
  };
  /** M: `review_pending` and an unconfirmed anchor cap every mode at `ask` (§5.19). */
  integrityCapped(): boolean;
  /** L10 `storage.assertQuota` (step 8): the agent's output folder is at its storage limit. */
  storageFull(agentId: string, outputDir: string): boolean;
}
