import type { HostInstall, HostWay, PausedReason } from '@koda/contracts/entities/automations';
import type { PermissionMode } from '@koda/contracts/entities/common';
import type { InstructionSource } from '@koda/contracts/entities/session';
import type { ChangeFeed, Db, EventPublisher, KernelMeta, WriteTx } from '../../db';
import type { Clock, Logger } from '../../kernel';
import type { HostKnowledge, KnowledgeOffer } from '../../knowledge';
import type { Snapshot } from '../../memory';
import type { HandOver } from '../automations';
import type { EventHandOver } from '../intake';
import type { HomeTools } from './home-tools';

/**
 * Automations on a computer that runs without this one (L18 §5.13). `HostSeam` is what the owner of
 * hosts implements (L24b, M10); without one nothing here answers. `HostWork` in `hosts.ts` is what it
 * calls. The seam keeps the tables of L24b §2.8 and moves them inside the transactions it is given.
 */

export interface HostFacts {
  id: string;
  name: string;
  /** Remote core with "Run on its own" on (L24b §5.33.1). */
  autonomous: boolean;
  linked: boolean;
  /** `autonomy_webhook_base`: where its own listener is reached (L24b §5.33.6). */
  webhookBase: string | null;
  /**
   * Its clock minus this one, from the last handshake (L24b §5.28 step 1); 0 when it was never
   * measured. Every time that a host reports is read through it.
   */
  clockAhead: number;
}

export type DesiredReason =
  | PausedReason
  | 'agent-paused'
  | 'taken-over'
  | 'automation-deleted'
  | 'agent-deleted'
  | 'autonomy-off'
  | 'host-archived';

export interface Desired {
  desired: HostInstall['desired'];
  reason: DesiredReason | null;
  rev: number;
}

/** One row of `host_installs` (L24b §2.8) with the state that §4.8 derives from it. */
export interface Install extends Desired {
  automationId: string;
  hostId: string;
  state: HostInstall['state'];
  /** The conflict rule of §4.8: exactly one side fires. */
  desktopFires: boolean;
  revInstalled: number | null;
  /** The host has not applied the newest desired state. */
  controlOwed: boolean;
  /** Since when. A wish that waits for its content is one too. */
  owedSince: number | null;
  /** The code of why the newest version is not there. */
  error: string | null;
  /** `lease_expired`, `orphan_stopped` or a pause of its own (§4.8 rules 1 and 2). */
  observed: { pausedReason: string; at: number } | null;
  /** Null: it runs until somebody changes it (§5.33.4). */
  leaseUntil: number | null;
  lastReconciledAt: number | null;
  lastHostRunAt: number | null;
  /** The address of a webhook trigger on the host, with the token of the host (§5.33.6). */
  webhookUrl: string | null;
}

export interface Installs {
  /** The install that is wanted, or else the newest one whose record still exists. */
  of(automationId: string): Install | undefined;
  /** Every install that is wanted. */
  wanted(): Install[];
  /** A record in any state, a removed one that was not deleted yet included (§2.8, §4.6 rule 5). */
  knows(tx: WriteTx, hostId: string, automationId: string): boolean;
  /** `resumeAfter`: occurrences up to it were this computer's (§4.8 note 1). */
  create(
    tx: WriteTx,
    input: { automationId: string; hostId: string; rev: number; resumeAfter: number | null },
  ): void;
  /** Bumps the generation (§4.8). A removal that never left this computer deletes the record. */
  want(tx: WriteTx, automationId: string, desired: Desired): void;
  /** `forced_at`: this computer fires at once, and the removal stays owed (§4.8, §5.33.4). */
  takeOver(tx: WriteTx, automationId: string): void;
  /**
   * The host will never answer again, so every record of it goes (§4.8 rule 5). Returns what the
   * newest of each automation was while the host could still fire it.
   */
  lost(tx: WriteTx, hostId: string): Install[];
}

/** What ends all installs of a host at once (L24b §4.8). */
export type HostEnd = Extract<DesiredReason, 'autonomy-off' | 'host-archived'>;

/** The writes of L24b §5.19 that are decided here. The reads and MCP go to their owners. */
export const HOME_TOOLS = [
  'task_create',
  'task_update',
  'task_comment',
  'remember',
  'forget_memory',
  'delegate',
  'channel_assign',
  'channel_transfer',
  'channel_reply',
  'channel_result',
  'channel_cancel',
  'routine_create',
  'routine_update',
  'routine_delete',
  'routine_run_now',
  'create_skill',
  'revise_skill',
] as const;
export type HomeTool = (typeof HOME_TOOLS)[number];

/** How the run was when it asked and could not be answered (L24b §2.7, R77). */
export interface Recorded {
  /** Its place in the backlog of the host. */
  seq?: number | undefined;
  /** On the clock of the host. */
  recordedAt: number;
  taint: 'clean' | 'exposed' | 'tainted';
  sources: string[];
  instructionSource: InstructionSource;
  unattended: boolean;
  mode: PermissionMode;
  chainDepth: number;
  /** `delegate { wait: true }`: the caller is held until it is answered (L19 §5.4). */
  waits: boolean;
}

export interface HomeCall {
  hostId: string;
  callId: string;
  rootRunId: string;
  runId: string;
  tool: HomeTool;
  input: unknown;
  /** Only of a deferred call that is sent again. */
  replay?: Recorded | undefined;
}

export type HomeOutcome =
  'applied' | 'pending_approval' | 'denied' | 'failed' | 'needs_user' | 'discarded';

/** What a repeat of the call is answered with (`host_home_calls.result_json`). */
export type HomeAnswer =
  | { status: 'done'; output: unknown; untrusted: boolean }
  /** An approval of its owner is open here. The output names what waits. */
  | { status: 'pending_approval'; output: unknown }
  | { status: 'worker'; workerRunId: string; sessionId: string; where: 'host' | 'desktop' }
  | { status: 'refused'; code: string; params?: Record<string, string | number> | undefined }
  /** `code`: why it failed. Without one the call needs a yes. */
  | { status: 'needs_user'; code?: string | undefined }
  | { status: 'discarded' };

export interface StoredCall {
  hostId: string;
  callId: string;
  rootRunId: string;
  runId: string;
  /** Null for a call that was not kept there first. */
  seq: number | null;
  tool: HomeTool;
  outcome: HomeOutcome;
  answer: HomeAnswer;
  /** Kept while a person has to decide. */
  payload: HomeCall | null;
}

/** `host_home_calls` (L24b §2.8, §5.19). */
export interface HomeCalls {
  find(hostId: string, callId: string): Omit<StoredCall, 'rootRunId' | 'seq'> | undefined;
  /**
   * Inserts the call or moves the one that waited for a person. `needs_user` emits
   * `host.deferred_needs_user` and leaving it `host.deferred_resolved`, both in `tx` (§5.19).
   */
  save(tx: WriteTx, call: StoredCall): void;
  /** Calls of this run that were applied, for limits that count per run. */
  applied(runId: string, tool: HomeTool): number;
}

export interface Placement {
  hostId: string;
  callId: string;
  callerRunId: string;
  rootRunId: string;
  workerRunId: string;
  /** What the call asked for. `host` is the default (L19 §5.4). */
  wanted: 'host' | 'desktop';
  detached: boolean;
}

/**
 * Implemented once by the owner of hosts. It checks who is on the other end of the link and that the
 * calling run belongs there (§3.2, §5.16) before it calls anything of `HostWork`.
 */
export interface HostSeam {
  host(hostId: string): HostFacts | undefined;
  /** Native, or a CLI that is signed in there (§5.33.2, R59). */
  hasRuntime(hostId: string, agentId: string): boolean;
  /** The provider rules of §5.15 for the primary model. */
  reachesModel(hostId: string, input: { agentId: string; modelId: string | null }): boolean;
  /** Asks the host, so it can reject with `host.offline`. */
  hasPath(hostId: string, path: string): Promise<boolean>;
  installs: Installs;
  /** `hostlink.automations.runNow` (§4.8 rule 3). Rejects with `host.offline` without a link. */
  runNow(hostId: string, automationId: string, cause: 'manual' | 'test'): Promise<string>;
  calls: HomeCalls;
  /**
   * Joins the transaction that queued the worker (§5.32). A run placed on the host must be claimed
   * for it here, so that this computer never starts it; its bundle leaves after the commit. A run
   * that stays here gets its `host_delegations` row (§4.9), and `HostWork.workerResult` has what goes
   * to the caller. Answers where the run goes.
   */
  place(tx: WriteTx, placement: Placement): 'host' | 'desktop';
  /** Its caller does not wait for this worker after all, and its end stops nobody (L19 §5.4). */
  detach(tx: WriteTx, hostId: string, callId: string): void;
}

/** The agent behind an automation, as far as an install depends on it. */
export interface HostAgent {
  state: 'active' | 'paused' | 'archived';
  /** Changes with everything that the template bundle holds of it (§5.13.2). */
  version: string;
}

/** Whether the words of its runs come from outside (L09 §5.6). */
type Audience = { external: boolean };

export interface HostWorkDeps extends EventPublisher {
  db: Db;
  clock: Clock;
  feed: ChangeFeed;
  meta: KernelMeta;
  logger: Logger;
  seam: HostSeam;
  automations: HandOver;
  intake: EventHandOver;
  agents: {
    get(id: string): HostAgent | undefined;
    /** Agents that `@Name` in a text of the user names (L19 §5.4). */
    mentioned(text: string): string[];
    /** Notes of the agent itself that its automation may see, the newest first (L11 §5.10). */
    memories(agentId: string, audience: Audience): Snapshot['entries'];
    /** Items that the person lets onto hosts (L13 §5.10). */
    knowledge(agentId: string, audience: Audience): HostKnowledge;
    /** Everything that it knows, with its size and whether it may go (L13 §5.10). */
    knowledgeOffers(agentId: string, audience: Audience): KnowledgeOffer[];
    /** Accounts that the grants of the agent use and that keep it here (L16 §5.11). */
    keptAccounts(agentId: string, hostId: string): string[];
    /** All of its accounts and those of the trigger, with what each does there. */
    accounts(
      agentId: string,
      hostId: string,
      watched: readonly { source: string; accountId: string }[],
    ): { integrationId: string; accountId: string; label: string; way: HostWay }[];
    /** Its MCP servers that are not on this host (L15 §5.15). */
    servers(agentId: string, hostId: string): string[];
    /** The models that take over when its own has nothing to give. */
    fallbacks(agentId: string): string[];
  };
  /** Whether what the events of this source are read with may be on the host. */
  accountOnHosts(at: { source: string; accountId: string; hostId: string }): boolean;
  /** Second registrations for the resources that installed automations watch. */
  receivers: { sync(): void };
  home: HomeTools;
  /** "Ran on <host> at <time>" under a delivered result. */
  note(tx: WriteTx, input: { conversationId: string; host: string; at: number }): void;
}
