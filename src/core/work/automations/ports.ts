import type { PermissionMode } from '@koda/contracts/entities/common';
import type { Automation, AutomationWebhook } from '@koda/contracts/entities/automations';
import type { InstructionSource, RunTrigger } from '@koda/contracts/entities/session';
import type { KodaErrorCode } from '@koda/contracts/errors';
import type { EventPayload } from '@koda/contracts/events';
import type { Principal } from '@koda/contracts/principal';
import type { ChangeFeed, Db, EventPublisher, WriteTx } from '../../db';
import type { Clock, IdGenerator, Logger } from '../../kernel';
import type { ListenerRoutes } from '../listener';
import type { EventPath, EventTrigger } from './external';

/** What the automations need from the rest of the Core (L18). `core/api/compose` supplies it. */

export interface AgentFacts {
  name: string;
  state: 'active' | 'paused' | 'archived';
  /** Its own limit for one run (L10), null without one. */
  maxRunSeconds: number | null;
}

/** One run as L18 §5.9 and §5.8 describe it. The engine checks only its form (R4126). */
export interface RunRequest {
  automationId: string;
  automationRunId: string;
  agentId: string;
  trigger: Extract<RunTrigger, 'automation' | 'routine'>;
  principal: Principal;
  instructionSource: InstructionSource;
  modeCap: PermissionMode | null;
  chainDepth: number;
  /** Sources that taint the session at its start. */
  taint: readonly string[];
  text: string;
  /** The part of the thread key after the automation; null for a thread of its own. */
  threadId: string | null;
}

/** Set when nobody allowed the runtime of the agent to work for outsiders (L10 §5.5.1). */
export type UnallowedRuntime = Pick<EventPayload<'automation.run_skipped'>, 'runtime' | 'target'>;

export type RunStarted =
  | { status: 'started'; runId: string; sessionId: string; conversationId: string }
  | ({ status: 'skipped'; reason: 'audience' | 'kill-switch' } & UnallowedRuntime)
  | { status: 'refused'; code: KodaErrorCode; params?: Record<string, string | number> };

export interface RunFacts {
  status:
    | 'queued'
    | 'running'
    | 'waiting_approval'
    | 'waiting_input'
    | 'paused'
    | 'held'
    | 'interrupted'
    | 'completed'
    | 'failed'
    | 'cancelled';
  holdReason: string | null;
  /** When it took a held or paused state. */
  since: number;
  error: { code: KodaErrorCode; params?: Record<string, string | number> } | null;
  tainted: boolean;
}

export interface FinalMessage {
  messageId: string;
  text: string;
}

export type Delivered =
  { status: 'posted'; messageId: string } | { status: 'refused'; code: KodaErrorCode };

export interface AutomationEngine {
  /**
   * False while the model cannot be reached yet: the vault is locked, or the Core has just started
   * and its connections have not answered. A run waits for that and does not fail.
   */
  ready(agentId: string, modelId: string | null): boolean;
  /**
   * A host reads the installed template and asks its models before the transaction that starts the
   * run (L24b §5.33.2). False while the run has to wait. A desktop has nothing to prepare.
   */
  prepare?(automationId: string): Promise<boolean>;
  /** Opens a new session in `conversationId`. `conversation.busy` while its last run is going. */
  start(tx: WriteTx, request: RunRequest & { conversationId: string }): RunStarted;
  /** A run whose instruction came from outside, in the hidden conversation of its thread. */
  startExternal(tx: WriteTx, request: RunRequest): RunStarted;
  facts(runId: string): RunFacts | undefined;
  final(runId: string): FinalMessage | null;
  stop(runId: string, principal: Principal, tx: WriteTx): void;
  /** The hidden conversation of an automation, on the host where it works (null = this computer). */
  open(
    tx: WriteTx,
    input: { automationId: string; agentId: string; name: string; hostId: string | null },
  ): string;
  /** The model its runs use; null for the agent's own. */
  setModel(tx: WriteTx, conversationId: string, modelId: string | null): void;
  dm(tx: WriteTx, agentId: string): string;
  /** What the runs of another computer left for the first one here. */
  handedOver?(automationId: string): { text: string; tainted: boolean } | undefined;
  conversationOf(sessionId: string): string | null;
  /** Whether a result can be posted there. */
  canReceive(conversationId: string): boolean;
  /** Closes the threads of outside senders: the next delivery of each opens a new conversation. */
  releaseThreads(tx: WriteTx, automationId: string): void;
  /**
   * Stops the runs of automation runs that ended, and removes the hidden conversations of
   * automations that are gone.
   */
  sweep(): void;
  /** Throws when the agent may not join the conversation. */
  deliver(
    tx: WriteTx,
    input: {
      conversationId: string;
      agentId: string;
      runId: string;
      tainted: boolean;
      messageId: string;
    },
  ): Delivered;
}

/** What a routine remembers of the runs that wrote it (§5.15). It only gets narrower. */
export interface RoutineProvenance {
  modeCap: PermissionMode | null;
  chainDepth: number;
}

/** A run that writes a routine of its own agent. */
export interface AgentAuthor {
  runId: string;
  /** After this write; `current` is null for text that no agent wrote. Throws to refuse it. */
  provenance(current: RoutineProvenance | null): RoutineProvenance;
}

/** A run that starts a routine of its own agent (`routine_run_now`). */
export interface RoutineCaller {
  runId: string;
  mode: PermissionMode;
  chainDepth: number;
  tainted: boolean;
}

export interface AutomationSecrets {
  /** Makes a secret for the automation, usable with every scheme (`whsec_<base64>`). */
  create(automationId: string, principal: Principal): Promise<string>;
  /** Throws `vault.locked` or `secret.not_found`. */
  read(ref: string): string;
  reveal(ref: string, principal: Principal): Promise<string>;
  /** Puts a new value behind the same ref, so the old one ends at once. */
  rotate(ref: string, automationId: string, principal: Principal): Promise<void>;
  health(ref: string): 'ok' | 'missing' | 'locked';
  /** Takes the secret of a Secure Form for the automation. */
  claim(tx: WriteTx, formId: string, automationId: string): string;
  remove(tx: WriteTx, automationId: string, principal: Principal): void;
}

export interface PayloadStore {
  /** Writes the payload and runs `bind` in the transaction that keeps it. */
  put(
    automationRunId: string,
    json: string,
    bind: (tx: WriteTx, blobId: string) => void,
  ): Promise<void>;
  read(blobId: string): Promise<string | null>;
  /** Makes the run a second owner of a payload that is stored already. */
  share(tx: WriteTx, blobId: string, automationRunId: string): void;
  drop(tx: WriteTx, blobId: string, automationRunId: string): void;
}

export type PrecheckResult =
  | { kind: 'exit'; code: number; stdout: string }
  /** It did not start, was refused, or ran over its time or output. */
  | { kind: 'failed' };

export type RunPrecheck = (input: {
  agentId: string;
  /** The computer that the automation works on. Null for this one. */
  hostId: string | null;
  argv: readonly [string, ...string[]];
  cwd: string | null;
  signal: AbortSignal;
}) => Promise<PrecheckResult>;

export interface AutomationSettings {
  maxRunsPerHour(): number;
  autoPauseAfter(): number;
  wakeToRun(): boolean;
  /** L09 §5.14's wall time of unattended runs, in seconds. */
  unattendedSeconds(): number;
}

export interface RunCost {
  tokens: number | null;
  billedUsd: number | null;
  equivalentUsd: number | null;
}

/**
 * A second place that fires automations instead of this one (L18 §5.13.3). Left out until there is
 * one, and then this computer fires everything.
 */
export interface Elsewhere {
  /**
   * True while this computer must not fire it. An event that was stored before the automation went
   * away is still fired here, so the caller names its `seq`.
   */
  fires(automationId: string, eventSeq?: number): boolean;
  /** No other place fires it either, and this one will again soon. A webhook is to come back then. */
  waits?(automationId: string): boolean;
  /** In the transaction of every change of the automation or of one of its runs, or before its row goes. */
  changed(tx: WriteTx, automationId: string, op: 'upsert' | 'delete'): void;
  /** Run now and test of an automation that it fires. */
  start(automationId: string, cause: 'manual' | 'test'): Promise<string>;
  /** What the views add to such an automation. */
  view(automationId: string): Pick<Automation, 'hostInstall'>;
  /** Ended runs that only this computer has and another one still wants. */
  unseen?(automationId: string): number;
  webhook(automationId: string): Omit<AutomationWebhook, 'scheme'> | undefined;
}

export interface AutomationsDeps {
  db: Db;
  clock: Clock;
  ids: IdGenerator;
  feed: ChangeFeed;
  publisher: EventPublisher;
  logger: Logger;
  settings: AutomationSettings;
  agents: { get(id: string): AgentFacts | undefined };
  accounts: { connected(id: string): boolean };
  /** The events a trigger may name (L18 §5.7.1). Its sources are E2's. */
  events: {
    knows(source: string, event: string): boolean;
    /** The names its filter can use, as `automations.eventCatalog` lists them. */
    fields?(source: string, event: string): readonly string[];
    /** How the events of a trigger reach `receiver` now. Undefined while nothing brings them. */
    path?(trigger: EventTrigger, receiver: string): EventPath | undefined;
  };
  killSwitch: { isEngaged(): boolean };
  engine: AutomationEngine;
  secrets: AutomationSecrets;
  payloads: PayloadStore;
  precheck: RunPrecheck;
  cost(automationRunId: string): RunCost;
  /** Arms the one wake timer of the machine, or clears it. Never fails: whether the system took it. */
  wake(at: number | null): Promise<boolean>;
  listener: ListenerRoutes;
  /** Text of a stranger inside its delimiters. */
  untrusted(text: string, source: string): string;
  /** It was turned on, so what the inbox said about it is over (R4114). After the commit. */
  turnedOn(automationId: string): void;
  /** 32 random bytes in base64url. */
  token(): string;
  elsewhere?: Elsewhere;
}
