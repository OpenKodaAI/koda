export type * from './external-ports';
export type { RuntimesService, SubscriptionService } from '@koda/contracts/rpc/connection-service';
import type { EffortLevel } from '@koda/contracts/entities/common';
import type {
  InterruptReason,
  RuntimeCapabilities,
  RuntimeEvent,
  RuntimeKind,
} from '@koda/contracts/entities/runtime';
import type { UsageCounts, UsageEventInput, UsagePurpose } from '@koda/contracts/entities/usage';
import type { AssembledRequest, PromptMessage } from '../context';

/**
 * Ports of the runtimes module (L05; Q1: frozen at M3, only `native` is built before M6). N adds
 * methods but does not rename or remove what other packages consume.
 */

// ---------------------------------------------------------------------------------------------
// Offered

/** The model of one step: what the run snapshot fixed at dispatch (L06 §2.3). */
export interface TurnModel {
  credentialId?: string | undefined;
  /** `<prv_id>:<slug>`. */
  modelId: string;
  slug: string;
  effort: EffortLevel | null;
  maxOutputTokens: number | null;
}

export interface RuntimeTurn {
  runId: string;
  stepId: string;
  signal: AbortSignal;
  /** Native: the step's model and the request L07 assembled for it (§5.1). */
  model: TurnModel;
  request: Pick<AssembledRequest, 'messages' | 'tools' | 'providerOptions'>;
  /** Ledger attribution of the call (L21 §2.1); `runId` and `stepId` at least. */
  attribution: NonNullable<UsageEventInput['attribution']>;
  /** L21 §5.2 key of the call (`<run>:<step>:<attempt>:<slug>:0`). */
  idempotencyKey: string;
  /** Which model of the chain of the run this is (L21 §2.1). */
  fallbackHop?: number;
  purpose: UsagePurpose;
  /** Native: called in the turn that writes the ledger row of the call (L09 §5.13, R5755). */
  settle?: ((left?: number) => void) | undefined;
}

/**
 * What a native step yields beyond the normalised events: the ledger row its `usage.reported`
 * was written as (`steps.usage_event_id`, `step.finished`), and the counts as recorded.
 */
export type NativeStepEvent =
  | RuntimeEvent
  | { type: 'usage.recorded'; usageEventId: string | null; usage: UsageCounts | null }
  /**
   * The call failed or was cut: its ledger row (linked to the step, L21 AC 8) and when the
   * provider said its window resets (epoch ms; L06 row 27 `hold_until`), before the error.
   */
  | { type: 'call.failed'; usageEventId: string | null; resetAt: number | null };

export interface Runtime {
  kind: RuntimeKind;
  capabilities(): RuntimeCapabilities;
  /** Streams the runtime's events for one model step. */
  turn(input: RuntimeTurn): AsyncIterable<RuntimeEvent>;
  interrupt(runId: string, reason: InterruptReason): void;
}

/** L05 §3.1 `oneShot` (§5.13): role calls (`title`, handoff) through provider-net. */
export interface OneShotRequest {
  modelId: string;
  purpose: UsagePurpose;
  system: string;
  prompt: string;
  maxOutputTokens: number;
  signal: AbortSignal;
  attribution?: UsageEventInput['attribution'];
  settle?: ((left?: number) => void) | undefined;
}

/** The native runtime (L05 §5.2): one `streamText` call per step, through provider-net. */
export interface NativeRuntime extends Runtime {
  kind: 'native';
  /** `turn` plus the ledger row of the call (`usage.recorded`). */
  step(input: RuntimeTurn): AsyncIterable<NativeStepEvent>;
  /** L05 §3.1: native steering injects at the next step boundary. */
  steer(runId: string): 'injected';
  /** L05 §3.1: compaction is L07's at M4; the native runtime has none at M3. */
  compact(runId: string): 'unsupported';
  oneShot(input: OneShotRequest): Promise<{ text: string; usage: UsageCounts | null }>;
  /** Ends every turn of the runtime (Core quit); idempotent. */
  dispose(): void;
}

export interface RuntimeRegistry {
  get(kind: RuntimeKind): Runtime | undefined;
  native(): NativeRuntime;
}

// ---------------------------------------------------------------------------------------------
// Consumed (provider-net, adapted in compose)

export interface ModelStepTool {
  name: string;
  description: string;
  inputSchema: Readonly<Record<string, unknown>>;
  providerOptions?: Readonly<Record<string, Readonly<Record<string, unknown>>>> | undefined;
}

export interface ModelStepInput {
  credentialId?: string | undefined;
  modelId: string;
  purpose: UsagePurpose;
  idempotencyKey: string;
  messages: readonly PromptMessage[];
  tools: readonly ModelStepTool[];
  providerOptions?: Readonly<Record<string, Readonly<Record<string, unknown>>>> | undefined;
  maxOutputTokens?: number | undefined;
  effort?: EffortLevel | undefined;
  attribution?: UsageEventInput['attribution'];
  signal: AbortSignal;
  settle?: ((left?: number) => void) | undefined;
}

export type ModelStepPart =
  | { type: 'text-delta'; text: string }
  | { type: 'reasoning-delta'; text: string }
  | { type: 'tool-call'; toolCallId: string; toolName: string; input: unknown }
  | {
      type: 'finish';
      finishReason: 'stop' | 'length' | 'content-filter' | 'tool-calls' | 'error' | 'other';
      usage: UsageCounts | null;
      costMicro: number | undefined;
      usageEventId: string | null;
    }
  | { type: 'failed'; usageEventId: string | null; retryAfterMs: number | null };

/** provider-net's `createStepStream` (one `streamText` call, one ledger row). */
export interface ModelSteps {
  stream(input: ModelStepInput): AsyncIterable<ModelStepPart>;
}

/** provider-net's `oneShot` (one call, one ledger row). */
export interface ModelOneShot {
  oneShot(input: OneShotRequest): Promise<{ text: string; usage: UsageCounts | null }>;
}
