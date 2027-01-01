import type { KodaErrorCode } from '@koda/contracts/errors';
import type { HomeGrants, LinkInput, RunBundleV1 } from '@koda/contracts/link/run-bundle';
import type { TaintState } from '@koda/contracts/entities/guardrails';
import type { Db, EventPublisher, WriteTx } from '../../db';
import type { Mirrors } from '../../engine';
import type { Clock, IdGenerator, Logger } from '../../kernel';
import type { Blobs } from '../../storage';
import type { MirroredFiles } from '../../uploads';
import type { CoreLinks, CoreSession, HostCalls } from '../link/ports';
import type { ApprovalCards } from '../approvals/ports';
import type { LedgerDeps } from '../ledger/ports';
import type { SyncRows } from '../link/sync-row';
import type { LocalModels } from './local-models';

export type { LocalModels };

/** What the runs on hosts need from the rest of this desktop's Core (L24b §4.5, §4.6, §5.15). */

/** A run that the host has not seen, with what decides how its session begins there. */
export interface RunToBuild {
  runId: string;
  hostId: string;
  sessionId: string;
  /** Null while the host has no session of this mirror: then the bundle carries the history. */
  hostSessionId: string | null;
  input: LinkInput;
}

/** A blob that only the bundle names. It lives as long as the bundle. */
export type KeepBlob = (bytes: Uint8Array) => Promise<string>;

export type LinkCredential = Parameters<
  HostCalls['hostlink']['runs']['credentials']
>[0]['credentials'][number];

export interface RunBundles {
  build(run: RunToBuild, keep: KeepBlob): Promise<RunBundleV1>;
  /** The values behind the references of a bundle. Nothing else is ever sent (L24b §5.10). */
  credentials(bundle: RunBundleV1): Promise<LinkCredentials>;
}
export interface LinkCredentials {
  values: LinkCredential[];
  /** Some value could not be made now. It is tried again. */
  missing: boolean;
}

/** Why a mirror was cut from its host (L24b §4.5). */
export type CutReason =
  | 'invalid_page'
  | 'foreign_id'
  | 'session_unknown'
  | 'data_dir_changed'
  | 'namespace_reset'
  | 'host_removed'
  | 'mode_changed';

/** What an installed automation is, for a run that the host began with it (§4.6 rule 5). */
export interface InstalledTemplate {
  automationId: string;
  homeGrants: HomeGrants;
  modelIds: readonly string[];
  runCapMicroUsd: number | null;
  capBasis: 'billed' | 'equivalent';
}

export interface HostRunsDeps {
  db: Db;
  clock: Clock;
  ids: IdGenerator;
  logger: Logger;
  publisher: EventPublisher;
  cores: CoreLinks;
  sync: SyncRows;
  mirrors: Mirrors;
  blobs: Pick<Blobs, 'info' | 'put' | 'addRef' | 'removeRef' | 'pathOf'>;
  files: Pick<MirroredFiles, 'drop' | 'arrived' | 'carried' | 'shows'>;
  bundles: RunBundles;
  mirrorUsage: LedgerDeps['mirrorUsage'];
  approvals: ApprovalCards;
  budgets: {
    /** What the whole tree of this run may cost in all, from what is left of the period now. */
    periodCap(rootRunId: string): number | null;
  };
  local: LocalModels;
  installs: {
    /** Undefined when this desktop never gave that install, or that agent with it, to the host. */
    of(hostId: string, installId: string, agentId: string): InstalledTemplate | undefined;
    /** The same for an agent that a run of the automation gave work to there (§5.32). */
    worker(hostId: string, rootRunId: string, agentId: string): InstalledTemplate | undefined;
    /** More runs of the installed automations have ended there, and all of them is here. */
    ended(session: CoreSession, head: number): void;
  };
  /** Whether the host has a Core of its own. */
  hasCore(hostId: string): boolean;
  /** Why it takes no new work now (L24b §5.22). */
  refusal(hostId: string): KodaErrorCode | undefined;
  /** How many runs may be at work there (L24b §5.11). */
  concurrency(hostId: string): number;
  killEngaged(): boolean;
  /** What the interface shows of the host is another thing now. */
  hostChanged(hostId: string): void;
  /** Asks for the connection once. A host that a person disconnected stays that way. */
  meet(hostId: string): void;
  /** The state of the session there. A mirror never knows less than its host. */
  raiseTaint(tx: WriteTx, sessionId: string, state: Exclude<TaintState, 'clean'>): void;
  /** A host met the limit of an account of this desktop. */
  limited(limit: {
    modelId: string;
    /** Absent for a connection without a key. */
    credentialRef?: string | undefined;
    resetAt: number | null;
    usageLimit: boolean;
  }): void;
  /** The log of a host says that a run went well. */
  completed?(runId: string): void;
  /**
   * The host works on this run no more, or must not. `stopped`: it did not come to its own end, so
   * the workers under it are over as well. In the transaction that learns it.
   */
  over?(tx: WriteTx, runId: string, stopped: boolean): void;
  /** The kill switch of the host itself is on (§5.26), so nothing that its runs asked for is done. */
  halted?(tx: WriteTx, hostId: string): void;
}
