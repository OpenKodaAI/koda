import type { Principal } from '@koda/contracts/principal';
import type { AttachmentPart } from '../uploads';
import type { ContextCategoryId, ContextUsageEntity } from '@koda/contracts/entities/context';
import type { SlashCommandEntity, TurnContextRef } from '@koda/contracts/entities/context';
import type {
  ConversationKind,
  PermissionMode,
  AutoCompact,
} from '@koda/contracts/entities/conversation';
import type { ModelProfile } from '@koda/contracts/entities/model';
import type { InstructionSource, RunTrigger } from '@koda/contracts/entities/session';
import type { ToolClass, ToolGroup, ToolOrigin } from '@koda/contracts/entities/tool';
import type { UsageCounts } from '@koda/contracts/entities/usage';
import type { RuntimeKind } from '@koda/contracts/entities/runtime';
import type { ProviderFamily } from './tokens/calibration';
import type { AutoCompactSetting } from './tokens/snapshot-row';
import type { PromptMessage, ProviderOptions } from './assembly/prompt';

export type { PromptMessage, ProviderOptions } from './assembly/prompt';
export type { ProviderFamily } from './tokens/calibration';
export type { AutoCompactSetting } from './tokens/snapshot-row';

/**
 * Ports of the context module (L07, the M3 half of §1.4). Frozen at the M3 contract freeze as
 * names and the methods below; X adds methods but does not rename or remove what others consume.
 */

// ---------------------------------------------------------------------------------------------
// Offered

/** One assembled model call: the frozen sections and the history (L07 §5.1). */
export interface AssembledTurn {
  /** `turn.context` blob of the run (sections 1–11, byte-identical within a run). */
  turnContextBlobId: string;
  estimateTokens: number;
  /**
   * The `turn.context` payload of the run. `fresh` = written by this call (the run's first model
   * call): the runner appends the session event in the transaction of the step's `step.started`
   * (L07 §5.1.1 item 1). Later calls return the stored ref with `fresh = false`.
   */
  turnContext: TurnContextRef;
  fresh: boolean;
  /** The request in section order, ready for the provider adapter (AI SDK `ModelMessage` shape). */
  request: AssembledRequest;
  /** Calibrated estimate per category, for the snapshot and the `turn.context` event. */
  categories: Readonly<Partial<Record<ContextCategoryId, number>>>;
  /** Uncalibrated o200k count of the whole request: what `calibrate` compares the report with. */
  rawTokens: number;
}

/** What the native runtime adapter sends (L07 §5.1, §5.9). */
export interface AssembledRequest {
  /** Sections 1–2 in order; the BP1 cache marker of `explicit` caching rides on the last one. */
  tools: readonly AssembledTool[];
  /** `system` messages for sections 3–9 then `user`/`assistant`/`tool` messages for 11–13. */
  messages: readonly PromptMessage[];
  /** Call-level provider options (`openai.promptCacheKey` for `automatic` caching). */
  providerOptions: ProviderOptions;
  /** Number of cache breakpoints placed (≤ 4, L07 AC 25). */
  breakpoints: number;
  /** sha256 of sections 1–9 (the stable prefix; L07 §5.9 cache key). */
  prefixHash: string;
}

export interface AssembledTool {
  name: string;
  description: string;
  inputSchema: Readonly<Record<string, unknown>>;
  providerOptions?: ProviderOptions;
}

export interface ContextAssembler {
  assemble(runId: string, stepId: string, signal?: AbortSignal): Promise<AssembledTurn>;
  overflow?(runId: string, stepId: string, signal: AbortSignal): Promise<AssembledTurn>;
}

export interface TokenAccounting {
  onSnapshot?(observer: (sessionId: string) => void): void;
  estimate(text: string): number;
  /** Feeds reported usage back into `token_calibration` (L07 AC 6). */
  calibrate(modelSlug: string, estimated: number, reported: number, family?: ProviderFamily): void;
  contextUsage(sessionId: string): ContextUsageEntity | null;
  /** The calibration ratio of a model (L07 §5.3; initial by family when unseen). */
  ratio(modelSlug: string, family?: ProviderFamily): number;
  /**
   * After a model call with reported usage (L07 §5.3 "Reported"): the snapshot's categories are
   * the call's estimates scaled to sum exactly to `inputTokens + cacheRead + cacheWrite` (AC 5),
   * `source = 'provider'`, and the model's ratio moves by the EMA rule (AC 6).
   */
  recordReported(input: ReportedCall): ContextUsageEntity;
  /**
   * `sessions.send` hard check (L07 §6, AC 26): fails `context.message_too_large` when the text is
   * estimated above 50 % of the window of the conversation's model.
   */
  assertMessageFits(
    text: string,
    limit: ContextLimitInput,
    model?: { slug: string; family: ProviderFamily },
  ): void;
}

export interface ReportedCall {
  sessionId: string;
  assembled: Pick<AssembledTurn, 'categories' | 'rawTokens'>;
  modelSlug: string;
  family: ProviderFamily;
  modelId: string;
  limit: ContextLimitInput;
  /** Resolved setting (`inherit` → the agent's `compact_policy`). */
  autoCompact: AutoCompactSetting;
  reported: Pick<
    UsageCounts,
    'inputTokens' | 'cacheReadTokens' | 'cacheWrite5mTokens' | 'cacheWrite1hTokens'
  >;
  asOfSeq: number;
}

/** What `limitTokens` and `bufferTokens` are computed from (L07 §5.3, §5.4). */
export interface ContextLimitInput {
  profile: Pick<ModelProfile, 'contextWindow' | 'maxInput' | 'maxOutput'>;
  /** The agent's `maxOutputTokens` (L10), null = default 16,000. */
  agentMaxOutputTokens: number | null;
}

/** `chat.slashCommands` (L07 §3.1, §5.10). */
export interface ContextFacade {
  slashCommands(input: { conversationId: string }): SlashCommandEntity[];
}

// ---------------------------------------------------------------------------------------------
// Consumed

/** The run as assembly reads it (S `RunStore`, with the conversation and agent it runs for). */
export interface ContextRun {
  runId: string;
  sessionId: string;
  conversationId: string;
  conversationKind: ConversationKind;
  agentId: string;
  initiatingPrincipal: Principal;
  trigger: RunTrigger;
  instructionSource: InstructionSource;
  unattended: boolean;
  permissionMode: PermissionMode;
  /** The triggering message (null for routine and automation runs, L07 §5.1.1 item 4). */
  inputMessageId: string | null;
  runtime: RuntimeKind;
  modelId: string;
  modelSlug: string;
  /** Provider brand of the run's connection (`anthropic`, `openai`, …): cache dialect, family. */
  providerBrand: string;
  autoCompact: AutoCompact;
  /** Whether the session is `tainted` (L09 §4.3), for envelopes of seeded text. */
  sessionTainted: boolean;
}

export interface RunsRead {
  run(runId: string): ContextRun | undefined;
}

/** The agent's prompt inputs (L10), read at the run boundary. */
export interface AgentPromptInfo {
  agentId: string;
  name: string;
  role: string;
  /** The instructions text of `instructionsVersion`. */
  instructions: string;
  instructionsVersion: number;
  /** L26 `agentLocale`. */
  locale: string;
  maxOutputTokens: number | null;
  /** The output folder for the Files section (L07 §5.2). */
  outputDir: string;
  memoryEnabled: boolean;
  /** L10 `compact_policy`: what a conversation's `inherit` resolves to (L07 §5.4). */
  compactPolicy: 'auto' | 'off';
  /** The user's profile name (L26), for the identity line. */
  userName: string;
}

export interface AgentPrompts {
  forAgent(agentId: string): AgentPromptInfo | undefined;
}

/** Section 4 (L07 §5.1): what the environment section states. */
export interface EnvironmentFacts {
  os: string;
  shell: string;
  hostAlias: string;
  workingDirectory: string | null;
  /** Where the agent leaves its files, when that is not on this computer. */
  outputDir?: string;
  branch: string | null;
  /** `AGENTS.md` (else `CLAUDE.md`) of a trusted worktree root, untruncated; null when none. */
  projectInstructions: { file: 'AGENTS.md' | 'CLAUDE.md'; text: string } | null;
}

export interface EnvironmentRead {
  forRun(run: ContextRun): EnvironmentFacts;
}

/** A tool definition as the model sees it (T's registry, L08 §5.8). */
export interface ContextToolDefinition {
  name: string;
  description: string;
  inputSchema: Readonly<Record<string, unknown>>;
  group: ToolGroup;
  origin: ToolOrigin;
  originRef: string | null;
  effectiveClasses: readonly ToolClass[];
  /** An eligible definition loaded through search or under the token threshold. */
  onDemand?: boolean;
  deferred: boolean;
}

/** T: `ToolRegistry.definitionsFor` with the input schema (adapted in compose). */
export interface ContextTools {
  definitionsFor(
    runId: string,
    visible: readonly ToolClass[],
    contextWindow?: number | null,
  ): readonly ContextToolDefinition[];
}

/** G: `Guardrails.visibleClasses` (L08 AC 6). */
export interface VisibleClasses {
  visibleClasses(runId: string): readonly ToolClass[];
}

/** The model profile of a model id (catalogue / providers directory, L04). */
export interface ModelProfiles {
  identity?(id: string): Pick<ContextRun, 'modelSlug' | 'providerBrand'> | undefined;
  profileOf(modelId: string): ModelProfile | undefined;
}

/** One model-visible tool call of the history (S steps with T's `tool_calls` row). */
export interface HistoryToolCall {
  /** Restricted result page. A broken reference chain is never portable. */
  searchOrigin?:
    (Pick<ContextRun, 'sessionId' | 'agentId' | 'modelId'> & { stepId: string }) | null | undefined;
  stepId: string;
  /** Provider id; null = keyed by `stepId` (re-keyed per provider, L07 §5.1). */
  providerCallId: string | null;
  toolName: string;
  args: unknown;
  status:
    | 'done'
    | 'failed'
    | 'denied'
    | 'cancelled'
    | 'unknown'
    | 'skipped'
    | 'running'
    | 'pending'
    | 'awaiting_approval';
  /** What the model was sent (enveloped, truncated, redacted by T), when the call ended. */
  modelResult: string | null;
  image?: { bytes: Uint8Array; mediaType: string; tokens: number } | undefined;
  /** The resolution of an `unknown` call (L06 §6.2). */
  resolution: 'happened' | 'run_again' | 'skip' | null;
}

/**
 * One message of the model-visible history, in order (S `MessagesRead`). An agent message comes
 * as one `assistant` entry per model step (its text and the calls that step made, L07 §5.1
 * section 12), so the entries of a finished step never change.
 */
export type HistoryEntry =
  | {
      kind: 'user';
      messageId: string;
      /** Sender from message.created. A steer can come from another principal. */
      principal?: Principal;
      /** The run this message triggered (its frozen turn context is replayed with it). */
      triggeredRunId: string | null;
      attachments?: readonly {
        name: string;
        tokens: number;
        part: AttachmentPart;
      }[];
      text: string;
      /** `[Name]:` prefix for other agents' and people's posts in a channel (L19). */
      authorLabel: string | null;
      /** L06 §5.10 delivered messages: the delivering run's taint. */
      deliveredBy: { runId: string; taint: 'clean' | 'exposed' | 'tainted' } | null;
      status: 'complete' | 'stopped' | 'failed' | 'streaming' | 'superseded' | 'deleted';
      branch: 'current' | 'rewound';
    }
  | {
      kind: 'assistant';
      messageId: string;
      runId: string | null;
      text: string;
      reasoning: { text: string; providerBrand: string } | null;
      toolCalls: readonly HistoryToolCall[];
      status: 'complete' | 'stopped' | 'failed' | 'streaming' | 'superseded' | 'deleted';
      branch: 'current' | 'rewound';
    };

export interface MessagesRead {
  /**
   * The session's model-visible history in order (own events, at M3 seed `empty` or `copy`).
   * `forAgent`: whose request it is for. In a channel the other agents' messages are attributed
   * text to that agent (§5.1, L19 §5.8).
   */
  history(
    sessionId: string,
    forAgent?: string,
  ): readonly HistoryEntry[] | Promise<readonly HistoryEntry[]>;
  /** The text of one message (the triggering message of a run, the reply-to quote). */
  text(messageId: string): string | undefined;
  /** The reply-to target of a message, if any. */
  replyToOf(messageId: string): string | null;
  /** Section 11 (L06 §5.8): the handoff summary of the session, if any. */
  handoffSummary(sessionId: string): string | null;
  /** The trigger payload of a webhook or event run (wrapped untrusted). */
  triggerPayload(runId: string): string | null;
}

/** Frozen turn contexts: `turn.context` events (S's log) and their blobs (storage). */
export interface TurnContextStore {
  /** The stored ref of a run, read from its `turn.context` event; undefined before the first call. */
  forRun(runId: string): TurnContextRef | undefined;
  /** Writes the blob (owner `turn_context`, the run) and returns its id and sha256. */
  put(runId: string, bytes: Uint8Array): Promise<{ blobId: string; sha256: string }>;
  /** The blob's bytes, undefined when it is missing (L07 §6 restore row). */
  read(blobId: string): Uint8Array | undefined;
}

/** L03 redactor (`secrets/redactor.ts`): frozen turn contexts pass it before storage (L07 §7). */
export interface TextRedactor {
  redact(text: string): { text: string };
}

/**
 * T: the untrusted envelope of L08 §5.5 (fresh 16-hex id per call, `<` of any inner
 * `untrusted_content` escaped). Assembly wraps trigger payloads, tainted delivered messages and
 * the handoff summary of a tainted session with it.
 */
export interface Envelope {
  wrap(source: string, text: string): string;
}

/** The conversation as `chat.slashCommands` reads it (engine `Conversations.get`). */
export interface SlashConversation {
  sessionId?: string;
  skillsSynced?: boolean;
  skills?: readonly { id: string; name: string; description: string }[];
  id: string;
  runtime: RuntimeKind;
}

export interface ConversationsRead {
  get(conversationId: string): SlashConversation | undefined;
}
export type * from './compaction-ports';
