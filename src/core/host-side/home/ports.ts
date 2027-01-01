import type { desktopServesContract } from '@koda/contracts/link';
import type { Db, WriteTx } from '../../db';
import type { Clock, KodaErrorCode, Logger } from '../../kernel';
import type { LinkClient } from '../../link';

/** What the runs of this host need from their desktop (L24b §5.19), and what this area needs. */

export type HomeClient = LinkClient<typeof desktopServesContract>['home'];

/** How the run was when it asked (R77). A write that waits keeps it. */
export interface Provenance {
  rootRunId: string;
  sessionId: string;
  taint: 'clean' | 'exposed' | 'tainted';
  sources: readonly { kind: string; ref?: string }[];
  instructionSource: 'owner' | 'agent' | 'external';
  unattended: boolean;
  mode: string;
  chainDepth: number;
}

export interface HomeCall {
  runId: string;
  /** The step of the tool call. It keeps this name for as long as it goes on (edge5#3). */
  callId: string;
  tool: string;
  input: unknown;
  signal: AbortSignal;
}

/** What the desktop answers to a write. */
export type Reply =
  | { status: 'done'; output?: unknown; untrusted: boolean; isError?: true }
  | { status: 'pending_approval'; output?: unknown }
  | {
      status: 'failed';
      code: string;
      params?: Record<string, string | number> | undefined;
    }
  | { status: 'worker'; workerRunId: string; where: 'host' | 'desktop' };

export type Written =
  | Reply
  /** Written down for the next link. */
  | { status: 'deferred' }
  /** Not written down: too many wait already. The run stops until they are gone. */
  | { status: 'deferred_full' }
  /** The run stops until the answer is there. Its call goes on later. */
  | { status: 'held' };

export interface WorkerEnd {
  output?: unknown;
  untrusted: boolean;
  failed: boolean;
}

export interface HostHomeDeps {
  db: Db;
  clock: Clock;
  logger: Logger;
  /** Throws when the run is not one of this host. */
  provenance(runId: string): Provenance;
  /** L06 rows 31b and 31c. False when the run cannot stop here. */
  hold(tx: WriteTx, runId: string): boolean;
  /** After an answer came: a run that waits for it may go on. */
  poke(): void;
  /**
   * The answer to a call that waited. It goes to the log of the run and, when the run still goes
   * on, to the model with its next step.
   */
  deliver(
    tx: WriteTx,
    call: { runId: string; callId: string; tool: string; service: string },
    result: Reply,
  ): void;
  /** The end of a worker that runs here; undefined while it goes on or has not arrived. */
  workerHere(workerRunId: string): WorkerEnd | undefined;
  /** The desktop stopped the run, or the one at the root of its tree. */
  toldToStop(runId: string): boolean;
  /** The kill switch is engaged here. */
  killed(): boolean;
  /** How long a run waits for its desktop (L09 §5.8.1). */
  patienceMs(): number;
}

export const OFFLINE: KodaErrorCode = 'host.home_unreachable';
