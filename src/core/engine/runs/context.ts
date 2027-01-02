import type { JoinConversation } from '../queue/ports';
import type { HistoryEntry } from '../../context';
import type { ChannelHooks, ChannelLimits, ChannelsDeps } from '../channels/ports';
import { DEFAULT_CHANNEL_LIMITS } from '../channels/ports';
import type { CliEngine } from '../cli';
import type { RunGitSessions } from '../checkpoints/git';
import { appendMessage, nextOrd } from '../messages/append';
import { parseEventPayload, type EventName } from '@koda/contracts/events';
import type { MessageBlockEntity } from '@koda/contracts/entities/message-blocks';
import type { Skill } from '@koda/contracts/entities/skills';
import type { Principal } from '@koda/contracts/principal';
import { KodaError, type Clock, type IdGenerator, type Logger } from '../../kernel';
import type { ChangeEntry, ChangeFeed, Db, EventStore, JsonValue, WriteTx } from '../../db';
import type { BlockEffects } from '../messages/blocks';
import type { WorkRows } from '../messages/work';
import type { Attachments } from '../../uploads';
import type { EngineEvents, ModelCheck } from '../ports';
import type { EngineLog } from '../log/log';
import type { RunRow } from './rows';
import type { HostRuns, MirrorArtifacts, MirrorComputer, MirrorFiles } from '../mirror/ports';
import type { LiveHub } from '../streams/hub';
import type {
  ConnectionLimits,
  ExportTarget,
  HoldProbe,
  KillSwitchRead,
  MessageIndex,
  RewindFiles,
  RunAgent,
  RunAgentDirectory,
  RunDriverPort,
  RunSettings,
  TaintSeed,
} from './ports';

/** What the M3 engine (sessions, runs, messages, queue, streams) is built from (L06). */
export interface EngineRunsDeps {
  db: Db;
  feed: ChangeFeed;
  events: EventStore;
  clock: Clock;
  ids: IdGenerator;
  logger?: Logger;
  agents: RunAgentDirectory;
  invocable?(agentId: string, name: string): Pick<Skill, 'id' | 'version'> | undefined;
  /** A (L09 §5.16); until composed, never engaged. */
  killSwitch: KillSwitchRead;
  /** G (L09 §4.3); until composed, copies nothing. */
  taint: TaintSeed;
  limits: ConnectionLimits;
  settings: RunSettings;
  holds?: HoldProbe;
  citations?: (
    runId: string,
    answer: string,
  ) => Extract<MessageBlockEntity, { type: 'sources' }> | null;
  /** In the transaction that writes the run. A host lists every run for its desktop (L24b §4.6). */
  onQueued?: (tx: WriteTx, runId: string) => void;
  /** After the commit of an event of this session. */
  onLogged?: (sessionId: string) => void;
  onFinished?: (runId: string) => void;
  /** L09 §4.1 requires cancellation of pending requests to commit with the run. */
  onCancelled?: (runId: string, tx: WriteTx) => void;
  bus: EngineEvents;
  models?: ModelCheck;
  /** Replaces the membership of L19 §5.5 in tests. */
  join?: JoinConversation;
  /** Current boot id (`runs.boot_id`, L01 §2). */
  bootId: string;
  exportTarget?: ExportTarget;
  rewindFiles?: RewindFiles;
  /** The same for a session on an SSH host. */
  hostFiles?: (hostId: string) => RewindFiles;
  /** L25's index for `messages.search` (S2); absent = the scan. */
  messageIndex?: MessageIndex;
  attachments?: Pick<Attachments, 'copy' | 'import'> &
    Partial<
      Pick<
        Attachments,
        'release' | 'renderImages' | 'discardImages' | 'attach' | 'list' | 'audio' | 'endTurn'
      >
    >;
  /** Hosts with a Core of their own (L06 §5.17). Absent: every session is this Core's. */
  hosts?: HostRuns;
  mirrorFiles?: MirrorFiles;
  mirrorArtifacts?: MirrorArtifacts;
  mirrorComputer?: MirrorComputer;
  /**
   * X (L07 §6, AC 26): `sessions.send` refuses a text estimated above half the window of an
   * addressed agent's model (`context.message_too_large`). Absent in unit tests.
   */
  messageFits?: (text: string, agent: RunAgent) => void;
  /** L19: limits, and what channels and workers read from other modules. */
  channels?: ChannelsDeps;
}

/** Persisted domain events the engine writes (L18 §2.6 rows of L06 §3.4). */
export type EngineDomainEvent = Extract<
  EventName,
  | 'conversation.created'
  | 'run.queued'
  | 'run.started'
  | 'run.held'
  | 'run.waiting'
  | 'run.resumed'
  | 'run.paused'
  | 'run.completed'
  | 'run.failed'
  | 'run.cancelled'
  | 'run.interrupted'
  | 'message.deleted'
  | 'conversation.archived'
  | 'channel.member_added'
  | 'channel.member_removed'
  | 'channel.lead_changed'
  | 'worker.started'
  | 'worker.finished'
  | 'worker.failed'
  | 'worker.cancelled'
>;

/** Why a run failed: a catalogued code with what its text needs. */
export interface RunError {
  code: string;
  params?: Record<string, string | number> | undefined;
}

export interface EngineCtx extends Omit<EngineRunsDeps, 'channels'> {
  /** Channels and workers (L19), late-bound: they are built over this context. */
  channels(): ChannelHooks | undefined;
  limitsOfChannels(): Pick<ChannelLimits, 'activePerConversation'>;
  git?: RunGitSessions;
  cli?: CliEngine;
  appendIn: BlockEffects['appendIn'];
  updateIn: BlockEffects['updateIn'];
  /** Says in the last answer of a run why it failed, and ends the answer (L06 §5.11). */
  answerFailed(tx: WriteTx, run: RunRow, error: RunError): void;
  /** The rows of the steps of a run in its reply (L08 §9.1). */
  work: WorkRows;
  compactionNotice(
    tx: WriteTx,
    sessionId: string,
    conversationId: string,
    id: string | null,
    strategy: string,
  ): void;
  compactions?: {
    forHandoff?(
      sessionId: string,
      entries: readonly HistoryEntry[],
      modelId: string,
    ): { entries: readonly HistoryEntry[]; preamble: string | null };
    runtimeCompleted?(
      sessionId: string,
      report: { beforeTokens: number | undefined; afterTokens: number | undefined },
    ): void;
    pause(sessionId: string): void;
    busy(sessionId: string): boolean;
    endRun(sessionId: string, runId: string, cancelled: boolean): void;
    switched?(tx: WriteTx, sessionId: string): void;
    prepareSwitch(conversationId: string, modelId: string): Promise<void>;
    /** `only`: one session of it. */
    purge(tx: WriteTx, conversationId: string, only?: string | null): void;
    inherit(tx: WriteTx, from: string, to: string, throughSeq: number): void;
  };
  hub: LiveHub;
  log: EngineLog;
  /** The run driver (N), late-bound: `start` after dispatch, `abort` on stop. */
  driver(): RunDriverPort | undefined;
  /** Asks the scheduler for a pass after the current transaction commits. */
  poke(tx?: WriteTx): void;
  /**
   * Conversations under maintenance (a rewind restoring files, §5.6): `sessions.send` and every
   * enqueue refuse them with `conversation.busy` until the maintenance commits or fails.
   */
  maintenance: Set<string>;
  inTx<T>(tx: WriteTx | undefined, fn: (tx: WriteTx) => T): T;
  /** Feed rows for `conversation:<id>` (and `agent:<id>`, L06 §4.1); returns the last seq. */
  touch(tx: WriteTx, conversationId: string, agentId?: string): number;
  record(
    tx: WriteTx,
    name: EngineDomainEvent,
    payload: Record<string, JsonValue>,
    principal: Principal,
    entity: { kind: string; id: string },
    /** The host whose log it comes from. */
    origin?: `host:${string}`,
  ): void;
}

export function createEngineCtx(
  { channels, ...deps }: EngineRunsDeps,
  parts: Pick<
    EngineCtx,
    | 'hub'
    | 'log'
    | 'driver'
    | 'poke'
    | 'appendIn'
    | 'updateIn'
    | 'answerFailed'
    | 'work'
    | 'channels'
  >,
): EngineCtx {
  return {
    ...deps,
    ...parts,
    limitsOfChannels: () => channels?.limits() ?? DEFAULT_CHANNEL_LIMITS,
    maintenance: new Set<string>(),
    compactionNotice(tx, sessionId, conversationId, id, strategy) {
      const key =
        strategy === 'truncate'
          ? 'run.notice.context_truncated'
          : strategy === 'prune'
            ? 'run.notice.context_pruned'
            : 'run.notice.context_compacted';
      appendMessage(
        parts.log,
        tx,
        sessionId,
        {
          messageId: deps.ids.next('msg'),
          ord: nextOrd(tx, conversationId),
          author: { kind: 'system' },
          blocks: [],
          notice: {
            kind: 'run',
            key,
            ...(id ? { compactionId: id } : {}),
            ...(strategy === 'runtime' ? { params: { strategy } } : {}),
          },
        },
        'system',
      );
    },
    inTx: (tx, fn) => (tx ? fn(tx) : deps.db.write(fn)),
    touch(tx, conversationId, agentId) {
      const entries: ChangeEntry[] = [
        { topic: 'conversations', entityId: conversationId, op: 'upsert' },
      ];
      if (agentId) entries.push({ topic: 'agents', entityId: agentId, op: 'upsert' });
      return deps.feed.append(tx, entries);
    },
    record(tx, name, payload, principal, entity, origin) {
      const parsed = parseEventPayload(name, payload);
      if (!parsed.success) {
        throw new KodaError('core.internal', { detail: `invalid ${name} payload` });
      }
      deps.events.append(tx, {
        name,
        principal,
        payload,
        entityKind: entity.kind,
        entityId: entity.id,
        ...(origin ? { origin } : {}),
      });
    },
  };
}
