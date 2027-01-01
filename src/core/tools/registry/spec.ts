import type { ConnectedSearch } from '../web/connected';
import type * as z from 'zod';
import type { ApprovalDetails } from '@koda/contracts/entities/approval';
import type { ToolCallKind } from '@koda/contracts/entities/message-blocks';
import type { ToolClass, ToolGroup, ToolOrigin } from '@koda/contracts/entities/tool';
import type { DecisionFacts, ToolFacts } from '../../guardrails';
import type { Clock } from '../../kernel';
import type { ToolCallOutcome, ToolScope } from '../ports';

/** The `ToolSpec` of L08 §5.1 and what an executor receives and returns. */

export type ViewKind = ToolCallKind | 'block' | 'none';

/** Per-call context handed to `execute` (and to dynamic classes and taint functions). */
export interface ToolCtx {
  operation?: () => Promise<ToolResult>;
  runId: string;
  stepId: string;
  sessionId: string;
  agentId: string;
  /** Fired by timeout, run stop, quit drain or kill switch; never by a steer (L08 §4.1). */
  signal: AbortSignal;
  scope: ToolScope;
  /** Exact file targets passed to policy for this attempt. */
  approvedPaths?: DecisionFacts['paths'];
  clock: Clock;
  /** Live output (the pipeline redacts and coalesces it into `tool.output` deltas). */
  emitOutput(text: string): void;
  /**
   * Reports, while the executor runs, whether the output so far is untrusted (L08 §5.5; adv-m3
   * tools #5). A function is asked when the call fails, times out or is cancelled, so partial
   * output that reached the model is wrapped and taints like a result. Absent outside the
   * pipeline.
   */
  markUntrusted?(mark: UntrustedMark | (() => UntrustedMark | null)): void;
}

export interface UntrustedMark {
  /** Knowledge and upload readers apply the actual level before returning content (L09 §5.15). */
  ownerRecorded?: boolean;
  /** Which level that was, for a run whose session is in another Core (L24b §5.19). */
  level?: 'exposed' | 'tainted';
  /** `source` attribute of the envelope (the tool, or the source call's tool). */
  source: string;
  origin: string | null;
}

export interface ToolResult<O = unknown> {
  output: O;
  isError?: boolean;
  blocks?: ToolCallOutcome['blocks'];
  /** Model-facing text; defaults to the JSON of `output`. */
  text?: string;
  /**
   * Wraps the result even when the tool does not always taint (§5.5 "when …" rows). `null`: the
   * executor established that this result is not untrusted (a `web_fetch` of the session's own
   * dev server), which overrides a static `taints: true`; absent: the static taint decides.
   */
  untrusted?: UntrustedMark | null;
  /**
   * There is no result yet: the run of the call was stopped until there is one (L06 row 31b). The
   * call stays `running`, and `execute` is asked again when the run goes on.
   */
  held?: true;
  /** The result already fits (read_file pages by lines, §5.4): never head/tail truncated. */
  selfLimited?: boolean;
  viewKind?: ViewKind;
  added?: number;
  removed?: number;
  exitCode?: number | null;
}

export interface AvailabilityCtx {
  runId?: string;
  sessionId: string;
  agentId: string;
  /** Tainted sessions do not see `request_secret` (L08 AC 25). */
  tainted: boolean;
}

/**
 * Decides again, right before the act. `urls` are addresses that nobody knew at the question, such
 * as the next one of a chain of redirects. They are judged with those of the facts.
 */
export type Recheck = (urls?: readonly string[]) => void;

/**
 * A native owner resolves data-dependent authority and the exact operation together.
 * Its binding is an opaque digest. No captured account or raw input enters the card.
 */
export interface NativeOperation {
  binding: string;
  target: string;
  declared: ToolClass[];
  facts: DecisionFacts;
  accountId?: string;
  processSet?: boolean;
  remoteEffect?: boolean;
  perform(ctx: ToolCtx, check: Recheck, retry: boolean): Promise<ToolResult>;
}

export interface ToolSpec<I = unknown, O = unknown> {
  operation?: (input: I, ctx: ToolCtx) => Promise<NativeOperation>;
  integration?: ToolFacts['integration'];
  connectedSearch?: ConnectedSearch;
  name: string;
  group: ToolGroup;
  origin: ToolOrigin;
  /** Model-facing English (≤ 1,024 chars). */
  description: string;
  input: z.ZodType<I>;
  output?: z.ZodType<O>;
  classes: readonly ToolClass[] | ((input: I, ctx: ToolCtx) => Promise<readonly ToolClass[]>);
  /**
   * Dynamic tools: every class a call may get, stored in `classes` for listing, search and
   * exposure (a tool is hidden only when all of these are denied for the run).
   */
  listedClasses?: readonly ToolClass[];
  /** Paths under an owner-specific root rather than the run's working directory. */
  fileTargets?: (input: I, ctx: ToolCtx) => NonNullable<DecisionFacts['paths']> | null;
  taints: boolean | ((input: I, result: ToolResult<O>, ctx: ToolCtx) => boolean);
  persistence?: 'memory' | 'skill' | 'routine' | 'instructions';
  /** The rows of the card when the call asks. Absent: the name of the tool and its targets. */
  about?: (input: unknown, agentId: string | null) => ApprovalDetails['rows'];
  acceptsSecretRefs?: {
    args: readonly string[];
    destination: (input: I, ctx: ToolCtx) => Promise<string>;
  };
  timeout: { defaultMs: number; maxMs: number };
  /** A timeout the call itself asks for (`shell { timeout_ms }`), capped at `maxMs`. */
  requestedTimeoutMs?: (input: I) => number | undefined;
  /** 1,000–32,000 (checked when the registry loads). */
  maxResultTokens: number;
  concurrency: 'parallel' | 'serial';
  deferred: boolean;
  /**
   * The executor is a process Koda starts for this call and kills on abort (L08 §4.1 process
   * set): an abort ends it `cancelled` with `tool.terminated`, never `unknown`.
   */
  processSet?: boolean;
  /** The desktop of this host carries the call out, and may have when its answer is lost (L08 §4.1). */
  homeCall?: boolean;
  view: {
    kind: ViewKind;
    labelKey: string;
    activityKey: string;
    target?: (input: I) => string;
  };
  available: (ctx: AvailabilityCtx) => boolean;
  /** Persistence proposals own their non-blocking approval and never perform an unreviewed write. */
  propose?: (input: I, ctx: ToolCtx, reasons: string[]) => Promise<ToolResult<O>>;
  execute: (input: I, ctx: ToolCtx) => Promise<ToolResult<O>>;
}

/** A spec with its input and output types erased, as the registry holds it. */
export type AnyToolSpec = ToolSpec<unknown, unknown>;

/**
 * Erases a spec's types for the registry. Sound because the pipeline parses every input with
 * `spec.input` before it reaches `classes`, `taints` or `execute`.
 */
export function defineTool<I, O>(spec: ToolSpec<I, O>): AnyToolSpec {
  return spec as unknown as AnyToolSpec;
}

/** L08 §5.6 timeouts per group. */
export const GROUP_TIMEOUTS = {
  git: { defaultMs: 60_000, maxMs: 300_000 },
  forge: { defaultMs: 60_000, maxMs: 300_000 },
  files: { defaultMs: 30_000, maxMs: 120_000 },
  shell: { defaultMs: 120_000, maxMs: 600_000 },
  meta: { defaultMs: 30_000, maxMs: 120_000 },
} as const;

export const DEFAULT_MAX_RESULT_TOKENS = 8_000;
export const MAX_RESULT_TOKENS_RANGE = { min: 1_000, max: 32_000 } as const;
