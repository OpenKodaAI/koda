import type { ChangeFeed, Db, EventCursors } from '../../db';
import type { Clock } from '../../kernel';
import type { InboxResolver, InboxWriter } from '../ports';

/**
 * Ports of the inbox producers and the needs-you projection (L25 §5.2, §5.13; package A wave 2).
 * The run and approval stores belong to S and A (`core/engine`, `core/guardrails`): the consumers
 * read them only through `InboxSources`, implemented in `core/api/compose/needs-you.ts`.
 */

/** The `runs` facts a producer or the projection reads (L06 §2.3). */
export interface RunSnapshot {
  id: string;
  agentId: string;
  conversationId: string;
  /** `runs.status` (L06 §4.1). */
  status: string;
  resumeTo: string | null;
  /** `runs.hold_reason` while `held`. */
  holdReason: string | null;
  /** `runs.hold_until` (UTC ms): a hold with a known end clears by itself. */
  holdUntil: number | null;
  parentRunId: string | null;
  /** The message the run answered: a failed run's Retry uses it (`runs.retry`). */
  inputMessageId: string | null;
  taskId: string | null;
  /** Set on a run that an automation started. */
  automationRunId: string | null;
  /** `runs.updated_at`: when a rebuild says the run became blocked. */
  changedAt: number;
  /** A step of the run is `unknown` (L06 §6.2). */
  hasUnknownStep: boolean;
  /** Why it failed (`runs.error_code`, `error_params`), while it is `failed`. */
  error?: { code: string; params?: Record<string, string | number> } | undefined;
  /** The person has a page of this run (L23 §5.8). */
  takeover?: { reasonKey: string; expiresAt: number } | undefined;
}

/** The words of a request (`inbox.decision.<about>`). */
export type AskAbout =
  | 'run'
  | 'change'
  | 'delete'
  | 'read'
  | 'open'
  | 'send'
  | 'fill'
  | 'screen'
  | 'agents'
  | 'channel'
  | 'invite';

/** The `approvals` facts a producer or the projection reads (L09 §2.1). */
export interface ApprovalSnapshot {
  id: string;
  kind: string;
  state: 'pending' | 'answered' | 'expired' | 'cancelled';
  runId: string | null;
  agentId: string | null;
  conversationId: string | null;
  messageId: string | null;
  /** What it asks for, in words and redacted (`{{title}}`): never the name of a tool inside Koda. */
  title: string;
  /** What is asked, when the kind does not say it (L25 §5.2.2). */
  about?: AskAbout;
  /** The folder it happens in. */
  place?: string;
  /** The run waits on it (L09 §5.8.1 "Blocks the run"). */
  blocking: boolean;
  requestedAt: number;
  expiresAt: number | null;
}

/** Held pushes of one task (L17 §3.5). */
export interface HeldPush {
  taskId: string;
  linkId: string;
  /** Outbox rows that wait for the user. */
  count: number;
  /** When the oldest of them was held (UTC ms). */
  oldestAt: number;
}

/**
 * What L17 keeps of the pushes that wait for the user (R4116). The rows of `needs_you` come from
 * here and never from counting events.
 */
export interface HeldPushSource {
  list(): HeldPush[];
  forTask(taskId: string): HeldPush | undefined;
}

/** A call that a host kept, which waits for a person (L24b §5.19). */
export interface DeferredWrite {
  hostId: string;
  callId: string;
  /** The tool that the run used. */
  service: string;
  /** A worker that only waits for "Run it now" (L19 §5.4). */
  worker: boolean;
  runId: string | null;
  agentId: string | null;
  conversationId: string | null;
  /** When the run asked for it (UTC ms). */
  recordedAt: number;
  /** What it holds, redacted. */
  detail: string;
}

/** What L24b keeps of those calls. The rows of `needs_you` come from here, as for held pushes. */
export interface DeferredWriteSource {
  list(): DeferredWrite[];
  /** The oldest one with this name. */
  forCall(callId: string): DeferredWrite | undefined;
}

/** Names behind the ids of the notices (R4664). Undefined: the row is gone, so there is no news. */
export interface NoticeFacts {
  budget(
    budgetId: string,
  ): { scope: 'run' | 'agent-day' | 'workspace-month'; agentId: string | null } | undefined;
  providerName(connectionId: string): string | undefined;
  /** `usable`: enabled and offered by its connection, so nothing forced a change away from it. */
  model(modelId: string): { name: string; usable: boolean } | undefined;
  skillName(skillId: string): string | undefined;
}

/** Names behind the ids of the work events. Nothing here is a secret or a message. */
export interface WorkFacts {
  /** `source` is a vendor's name, or null for a task that lives in Koda only. */
  task(taskId: string): { key: string; source: string | null } | undefined;
  /** The team or project a task source is linked to. */
  taskSourceScope(linkId: string): string | undefined;
  conversationTitle(conversationId: string): string | undefined;
  /** The agent of a routine or an automation. */
  automationAgent(automationId: string): string | undefined;
  accountIntegration(accountId: string): string | undefined;
  subscriptionResource(subscriptionId: string): string | undefined;
  /** A rule that still waits for the user, with the agent it is for. */
  pendingRule(ruleId: string): { agentId: string | null } | undefined;
  /** The first line of what the agent said last in a run. */
  lastWords(runId: string): string | undefined;
  /** The model that a row of the ledger names. */
  usedModel(usageEventId: string): string | undefined;
  /** An automation that a host has or had. */
  installedName(automationId: string): string | undefined;
  /** Where the copy of a conversation on a host is. */
  mirrorOf(sessionId: string): { hostId: string; conversationId: string } | undefined;
  /** `cleanupPending`: something of Koda is still there (L24b §5.23). */
  host(hostId: string): { name: string; archived: boolean; cleanupPending: boolean } | undefined;
}

/** What the upkeep and pull request items read (R4722, R4723). */
export interface UpkeepFacts {
  repoName(repoId: string): string | undefined;
  /** A pull request that is still open, as Koda saw it last. */
  openPull(repoId: string, number: number): { author: string } | undefined;
  /** `knowledge_items.status`. */
  knowledgeStatus(itemId: string): string | undefined;
  /** The rebuild of the vectors still waits for the user. */
  embeddingPaused(spaceId: string): boolean;
}

/** A message of an agent that calls the person by name. */
export interface NamedIn {
  messageId: string;
  conversationId: string;
  agentId: string;
  /** The line that does. */
  text: string;
}

/** Where agents call the person (R5678). The names stay in the store. */
export interface MentionFacts {
  /** The last message of a run that does. */
  inRun(runId: string): NamedIn | undefined;
  /** A comment of an agent on a task that does. */
  inComment(eventId: string): Pick<NamedIn, 'agentId' | 'text'> | undefined;
}

export interface InboxSources extends WorkFacts, NoticeFacts, UpkeepFacts {
  mentions: MentionFacts;
  /** The login that Koda uses on the forge of a project. */
  forgeLogin?: ((repoId: string) => string | undefined) | undefined;
  /** Absent until L17's two-way sync offers it: no push is held, so no row and no item exists. */
  heldPushes?: HeldPushSource | undefined;
  /** Absent where no host is known. */
  deferredWrites?: DeferredWriteSource | undefined;
  /** At that moment the automations of the host had stopped, because nobody came (L22 §5.8). */
  hadStopped?: ((hostId: string, at: number) => boolean) | undefined;
  /** A focused window shows this route (L25 §5.10). */
  viewing?: ((href: string) => boolean) | undefined;
  run(runId: string): RunSnapshot | undefined;
  /** The last computer session of the run ended because nobody came to its page (L23 §5.8). */
  takeoverExpired?(runId: string): boolean;
  approval(approvalId: string): ApprovalSnapshot | undefined;
  /** Pending blocking approvals of a run, oldest first. */
  pendingBlocking(runId: string): ApprovalSnapshot[];
  /** Pending approvals that block no run (no run, or L09 §5.8.1 "Blocks the run: no"). */
  pendingStandalone(): ApprovalSnapshot[];
  /** The pending approvals of the same agent in the same conversation as this one, oldest first. */
  pendingAsks(
    approval: Pick<ApprovalSnapshot, 'id' | 'conversationId' | 'agentId'>,
  ): ApprovalSnapshot[];
  /** Every pending approval that still has a run or a caller that waits for it, oldest first. */
  openAsks(): ApprovalSnapshot[];
  /** Runs that may be blocked on the user (rebuild): waiting, held, interrupted or with an unknown step. */
  candidateRuns(): RunSnapshot[];
  agentName(agentId: string): string | undefined;
}

/** What the consumers need to run (the kernel's services plus the inbox's write port). */
export interface InboxConsumerDeps {
  db: Db;
  feed: ChangeFeed;
  cursors: EventCursors;
  clock: Clock;
  inbox: InboxWriter & InboxResolver;
  sources: InboxSources;
  bus: { emit(name: 'needs_you.changed', payload: { count: number }): void };
  warn(message: string, fields: Record<string, unknown>): void;
  /** Subscribes to the kernel bus `feed.appended`; returns the unsubscribe. */
  onFeedAppended(handler: () => void): () => void;
}

export interface InboxConsumers {
  /** Catches up from the cursors (a missing needs-you cursor rebuilds) and follows the feed. */
  start(): void;
  stop(): void;
  /** Processes every pending event now (tests and `start`). */
  drain(): void;
  /** `needs-you.rebuild` (L25 §2.4): the rows of runs and pending approvals from their stores. */
  rebuild(): void;
}
