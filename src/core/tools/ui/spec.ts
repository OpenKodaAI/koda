import type { ZodType } from 'zod';
import type { TaintState } from '@koda/contracts/entities/guardrails';
import type { MessageBlockEntity, ToolCallKind } from '@koda/contracts/entities/message-blocks';
import type { ToolClass, ToolGroup } from '@koda/contracts/entities/tool';

/**
 * The tool declaration of L08 §5.1, as package U's tools (web, ui, secret) give it to T's
 * registry. T owns the registry and the pipeline; this file states only what U's tools need from
 * a call and give back, so the two packages meet on one shape (the coordinator folds it into
 * `core/tools/ports.ts` at merge). Field names follow L08 §5.1.
 */

/** What a tool may know about the call it serves (L08 §5.1 `ToolCtx`). */
export interface ToolCtx {
  runId: string;
  rootRunId: string;
  stepId: string;
  sessionId: string;
  conversationId: string;
  agentId: string;
  /** The run's `unattended` flag (L09 §5.14): picks the expiry of agent inputs. */
  unattended: boolean;
  /** The execution target is this machine (L00 §4.8). */
  local: boolean;
  /** Session taint at call time (L09 §4.3). */
  taint: TaintState;
  markSource?(path: string, check?: () => void): void;
  /** Fired by timeout, run stop, quit drain or the kill switch (L08 §5.3 step 6). */
  signal: AbortSignal;
  /**
   * Places a block in the run's current message (`message.block_snapshot`). `replace: 'plan'`
   * replaces the run's plan block in place (one per run, L08 §5.10 `update_plan`).
   */
  showBlock(block: MessageBlockEntity, options?: { replace?: 'plan' }): BlockHandle;
}

export interface BlockHandle {
  index: number;
  /** `message.block_updated` (a form marked submitted, a decision resolved). */
  update(block: MessageBlockEntity): void;
}

/** What `available` sees when exposure is computed (L08 §5.1, start of every step). */
export interface AvailabilityCtx {
  taint: TaintState;
  /** The run's model profile capabilities that gate a tool (L04). */
  model: { webSearch: boolean; vision: boolean };
  local: boolean;
}

/** The model-facing result; `untrusted` wraps it in the envelope (L08 §5.5). */
export interface ToolResult<O> {
  output: O;
  /** `source` / `origin` of the untrusted envelope; `null` = not wrapped, does not taint. */
  untrusted: { source: string; origin: string } | null;
}

export interface ToolView<I> {
  kind: ToolCallKind | 'block' | 'none';
  labelKey: string;
  activityKey: string;
  target?: (input: I) => string;
}

export interface NativeToolSpec<I, O> {
  name: string;
  group: ToolGroup;
  origin: 'native';
  /** Model-facing English (L08 §5.3: never shown to people). */
  description: string;
  input: ZodType<I>;
  /** Static classes, or computed per call (`dynamic_classes`, L08 §2.1). */
  classes: readonly ToolClass[] | ((input: I) => readonly ToolClass[]);
  /** Static taint; the result's `untrusted` decides per call for dynamic ones. */
  taints: boolean;
  /** `null` = no tool timeout (agent inputs expire per L09 §5.8.1 instead). */
  timeout: { defaultMs: number; maxMs: number } | null;
  maxResultTokens: number;
  concurrency: 'parallel' | 'serial';
  deferred: boolean;
  /**
   * The model's provider runs it inside the model call (`web_search`, R109): the definition goes
   * to the provider as its native tool and `execute` is never called by the pipeline.
   */
  providerExecuted?: boolean;
  view: ToolView<I>;
  available(ctx: AvailabilityCtx): boolean;
  execute(input: I, ctx: ToolCtx): Promise<ToolResult<O>>;
}

export const DEFAULT_MAX_RESULT_TOKENS = 8_000;

/** Classes of a call: the static list or the per-input function (L08 §5.3 step 3). */
export function classesOf<I>(spec: NativeToolSpec<I, unknown>, input: I): readonly ToolClass[] {
  return typeof spec.classes === 'function' ? spec.classes(input) : spec.classes;
}

/**
 * A spec with its input type erased, as a registry holds a heterogeneous list: `parse` is the
 * spec's Zod schema (L08 §5.3 step 2), the other functions take the parsed input.
 */
export interface RegisteredTool {
  spec: Omit<NativeToolSpec<unknown, unknown>, 'input' | 'classes' | 'execute' | 'view'> & {
    view: Omit<ToolView<unknown>, 'target'>;
  };
  parse(raw: unknown): { success: true; data: unknown } | { success: false; issues: string[] };
  classes(input: unknown): readonly ToolClass[];
  target(input: unknown): string | null;
  execute(input: unknown, ctx: ToolCtx): Promise<ToolResult<unknown>>;
}

export function registered<I, O>(spec: NativeToolSpec<I, O>): RegisteredTool {
  const { input: schema, execute, view } = spec;
  const { target, ...viewRest } = view;
  const typed = (input: unknown) => input as I;
  return {
    spec: {
      name: spec.name,
      group: spec.group,
      origin: spec.origin,
      description: spec.description,
      taints: spec.taints,
      timeout: spec.timeout,
      maxResultTokens: spec.maxResultTokens,
      concurrency: spec.concurrency,
      deferred: spec.deferred,
      ...(spec.providerExecuted === true ? { providerExecuted: true } : {}),
      available: (ctx) => spec.available(ctx),
      view: viewRest,
    },
    parse(raw) {
      const parsed = schema.safeParse(raw);
      if (parsed.success) return { success: true, data: parsed.data };
      return {
        success: false,
        issues: parsed.error.issues.map((i) => `${i.path.join('.') || '(root)'}: ${i.message}`),
      };
    },
    classes: (input) => classesOf(spec, typed(input)),
    target: (input) => (target ? target(typed(input)) : null),
    execute: (input, ctx) => execute(typed(input), ctx),
  };
}
