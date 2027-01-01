import type { KodaErrorCode } from '@koda/contracts/errors';
import type { HostCommand } from '@koda/contracts/link/commands';
import type { LinkInput } from '@koda/contracts/link/run-bundle';
import type { MirroredEvent } from '@koda/contracts/link/hostlink-runs';
import type { MessageBlockEntity } from '@koda/contracts/entities/message-blocks';
import type { Principal } from '@koda/contracts/principal';
import type { RunState } from '@koda/contracts/entities/session';
import type { WriteTx } from '../../db';
import type { MirroredArtifacts } from '../../artifacts';
import type { MirroredFiles } from '../../uploads';

/**
 * Sessions whose log belongs to the Core of a host (L06 §5.17). The desktop keeps a copy, and what
 * a user does to it goes to the host. `core/hosts/runs` implements this port: it owns the way
 * there, the outbox and what is owed (L24b §4.6, §5.24, §5.25).
 */

/** The commands of L24b §5.24 that need a procedure of the host. */
export type MirrorCommand = HostCommand;

export interface HostSend {
  runId: string;
  hostId: string;
  sessionId: string;
  input: LinkInput;
}

/** A message that the log of the host has not shown so far. */
export interface PendingInput {
  runId: string;
  hostId: string;
  input: LinkInput;
  sentAt: number;
  state: 'sending' | 'waiting' | 'failed';
  code?: string;
}

export interface MirrorRewind {
  toMessageId: string;
  files: 'restore' | 'keep';
  force?: boolean | undefined;
  expectedConflictDigest?: string | undefined;
}

export interface MirrorRewound {
  hostSessionId: string;
  restoredPaths: string[];
  skippedPaths: string[];
}

/** What became of a stop: the host never saw the run, it was asked, or there is nothing to stop. */
export type HostStop = 'cancelled' | 'asked' | 'over';

export interface HostRuns {
  /** The host has a Core of its own, so its sessions are copies here. */
  mirrors(hostId: string): boolean;
  /** False only when the linked Core is too old for the command. */
  isSupported(hostId: string, command: MirrorCommand): boolean;
  linked(hostId: string): boolean;
  /** Why the host takes no new work now: its Core has another version (L24b §5.22). */
  refusal(hostId: string): KodaErrorCode | undefined;
  send(tx: WriteTx, send: HostSend): void;
  /** A paused run that the host never got takes its turn again. False when the host has it. */
  release(tx: WriteTx, runId: string): boolean;
  /** In the order they were sent. */
  pendingInputs(sessionId: string): PendingInput[];
  /** Messages that are gone here and that the host has not deleted yet. */
  deleting(sessionId: string): string[];
  stop(tx: WriteTx, runId: string): HostStop;
  /** Refused with `host.offline` while the link is down. */
  control(runId: string, action: 'pause' | 'resume' | 'promote'): Promise<void>;
  /** False when the run there cannot take a word now. */
  steer(runId: string, input: LinkInput): Promise<boolean>;
  /**
   * The host goes back in its own log and opens a session there. Undefined when it has no session
   * of this mirror so far: nothing of it ran. Until `rewound` it is noted as asked.
   */
  rewind(sessionId: string, input: MirrorRewind, by: Principal): Promise<MirrorRewound | undefined>;
  /** The next session is open here too. */
  rewound(tx: WriteTx, sessionId: string): void;
  /** The host was asked to go back, and nobody here knows whether it did. */
  goingBack(sessionId: string): boolean;
  /** Where the files of the host stood at a message; null when it kept nothing (L20 §5.10). */
  checkpoint(sessionId: string, messageId: string): Promise<string | null>;
  /**
   * Takes a message away there. It returns the runs that carried it and that the host never saw:
   * they end with it.
   */
  delete(tx: WriteTx, sessionId: string, messageId: string): string[];
  react(
    sessionId: string,
    messageId: string,
    reaction: { emoji: string; actor: string; on: boolean },
  ): Promise<void>;
  continueQueue(sessionId: string): Promise<void>;
  /** The session is over here. What is left of it there may go, with its log when it is deleted. */
  closed(tx: WriteTx, sessionId: string, options: { delete: boolean }): void;
  /** The log of the host showed the message. */
  shown(tx: WriteTx, sessionId: string, messageId: string): void;
  /** The log of the host moved the run. */
  moved(tx: WriteTx, runId: string, to: RunState): void;
  /** The run left a model for another one. False when that is no model of its bundle. */
  fell(tx: WriteTx, runId: string, change: ModelChange): boolean;
}

export interface ModelChange {
  from: string;
  to: string;
  reason: string;
  resetsAt?: string | undefined;
}

/** The files of a message that lives on a host. */
export type MirrorFiles = Pick<
  MirroredFiles,
  'describe' | 'hold' | 'keep' | 'of' | 'bind' | 'copied' | 'pictures'
>;

/** The files that agents of a host made (R4909). */
export type MirrorArtifacts = MirroredArtifacts;

/** The browser and the screen of a host, as its log tells of them (L23 §5.11). */
export interface MirrorComputer {
  told(tx: WriteTx, from: MirroredRun, news: MirroredNews): void;
  shown(tx: WriteTx, from: MirroredRun, card: ComputerCard): void;
  /** The run is over. Its sessions are too, also when the host has not said so. */
  finished(tx: WriteTx, runId: string, at: number): void;
}
export type ComputerCard = Extract<MessageBlockEntity, { type: 'computer' }>;
export interface MirroredRun {
  hostId: string;
  sessionId: string;
  runId: string;
  agentId: string;
}
export interface MirroredNews {
  type: string;
  payload: Record<string, unknown>;
  at: number;
  principal: Principal;
}

/** One page of the log of a host (L24b §5.16). */
export interface MirrorPage {
  sessionId: string;
  hostId: string;
  events: readonly MirroredEvent[];
  /** Numbers whose event the host removed itself. */
  skipped: readonly (readonly [number, number])[];
}

export type MirrorResult =
  | { lastSeq: number; refused?: undefined }
  | { refused: 'invalid_page' | 'foreign_id'; detail: string };
