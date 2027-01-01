import type { Id } from '@koda/contracts/ids';
import type { InstallContentV1 } from '@koda/contracts/link/automations';
import type { RunBundleV1 } from '@koda/contracts/link/run-bundle';
import type { Db, WriteTx } from '../../db';
import type { EngineRuns } from '../../engine';
import type { Clock, IdGenerator, Logger } from '../../kernel';
import type { HeldSecrets } from '../../secrets';
import type { RunRequest, RunStarted } from '../../work/automations';
import type { HostlinkServices } from '../link';
import type { RunSnapshot } from '../runs';
import type { HostVault, VaultAccess, VaultGrant } from '../vault';

/** What a host does alone for the automations that its desktop installed (L24b §5.33). */

export type SetAutonomy = Required<NonNullable<HostlinkServices['autonomy']>>['set'];
export type AutonomyInput = Parameters<SetAutonomy>[0];

/** An install as this host holds it. */
export interface HeldInstall {
  installId: string;
  automationId: string;
  generation: number;
  desired: 'installed' | 'paused' | 'removed';
  desiredReason: string | null;
  templateSha256: string | null;
  leaseUntil: number | null;
}

/** The stops that the host makes by itself (L24b §5.33.4 `pausedReason`). */
export type ObservedStop = 'lease_expired' | 'orphan_stopped';

/** The vendor's answer to a refresh token. */
export type RefreshGrant = (
  grant: VaultGrant,
) => Promise<VaultAccess & { refreshToken?: string | undefined }>;

export interface AutonomyDeps {
  db: Db;
  clock: Clock;
  ids: IdGenerator;
  logger: Logger;
  vault: HostVault;
  killSwitch: { isEngaged(): boolean; engage(): Promise<void> };
  engine: Pick<EngineRuns, 'given' | 'service'>;
  snapshot: RunSnapshot;
  held: Pick<HeldSecrets, 'lend' | 'has' | 'drop'>;
  installs: {
    /** What the desktop put, when it is here whole. */
    contentOf(sha256: string): Promise<InstallContentV1 | undefined>;
    /** The references that the listener and the poller of each install read. */
    standing(): { installId: string; automationId: string; refs: string[] }[];
  };
  refresh: RefreshGrant;
  /** The desktop said again what this host may spend. A run that waits for more looks again. */
  moreToSpend(): void;
  /** An install that may fire again. Its schedule goes on from now. */
  wake(): void;
}

/** What the engine of automations asks of a host in place of a desktop's own agents. */
export interface HostFiring {
  /** False while the run has to wait. It reads and asks everything that a transaction cannot. */
  prepare(automationId: string): Promise<boolean>;
  open(tx: WriteTx, automationId: string): string;
  start(tx: WriteTx, request: RunRequest & { conversationId: string }): RunStarted;
  /** The words of an outsider. The engine finds its thread, as on a desktop (L18 §5.8). */
  startExternal(tx: WriteTx, request: RunRequest, deliver: () => RunStarted): RunStarted;
}

/** Where an agent that came with an install works for a run (L24b §5.32). */
export interface InstalledWorker {
  conversationId: Id<'cnv'>;
  /** The agent, its models and its rules, before anything is decided about it. */
  open(tx: WriteTx): void;
  /** Its run is there, in the same transaction. */
  began(tx: WriteTx, runId: string): void;
}

export type BundleRun = Pick<RunBundleV1, 'run' | 'session'>;
