import type { PolicySnapshotV1 } from '@koda/contracts/link/policy';
import type { ChangeFeed, Db, EventStore, WriteTx } from '../../db';
import type { Clock, DomainBus, Logger } from '../../kernel';
import type { CoreLinks, CoreSession } from '../link/ports';
import type { HostOwedView, HostRow, HostRows } from '../registry';
import type { DesktopVault } from '../vault';
import type { BootAccess } from './boot';

/** "Run on its own" as the person sees it on this computer (L24b §5.33). */

/** One budget of a day or a month, as it stands for one host. */
export interface HostBudget {
  limitMicroUsd: number;
  /** What the runs that the host began by itself have cost in this period. */
  usedByHost: number;
  /** After everything that was spent, and what the other hosts may still spend. */
  left: number;
}
export interface HostBudgets {
  /** Agents without a budget of the day are not here. */
  agentDay: Record<string, HostBudget>;
  /** Null: the workspace has no budget of the month. */
  workspaceMonth: HostBudget | null;
  since: { agentDay: number; workspaceMonth: number };
}

/** One grant that was made for a host, without its secrets (L16 §5.11). */
export interface HostGrant {
  grantId: `ihg_${string}`;
  hostId: string;
  vendor: string;
  accountLabel: string;
  kind: 'copy' | 'oauth-grant';
  status: 'push_owed' | 'active' | 'needs_reauthorize' | 'revoke_owed';
  revocable: 'endpoint' | 'manual';
  manualUrl?: string | undefined;
}

export interface Install {
  installId: string;
  automationId: `aut_${string}` | `rtn_${string}`;
  name: string;
  state: 'installing' | 'installed' | 'uninstall_owed' | 'desktop';
  desired: 'installed' | 'paused' | 'removed';
  desiredReason: string | null;
  revWanted: number;
  revInstalled: number | null;
  observed: unknown;
  uninstallOwed: boolean;
  /** Since when the host does something else than what is wanted. */
  owedAt: number | null;
  /** It did an older order. The newest one has not reached it. */
  behind: boolean;
}

/** The installs of the hosts (`hosts/installs`). */
export interface HostInstalls {
  /** Every install of the host is to be removed, for this reason. */
  removeAll(tx: WriteTx, hostId: string, reason: 'autonomy-off' | 'host-archived'): void;
  /** The host will never answer again (§4.8 rule 5). */
  settle(tx: WriteTx, hostId: string): void;
  /** Something that goes into them may have changed. */
  changed(): void;
  /** What they are made of now, before the policy that has to name their agents (§5.28 step 2). */
  prepare(session: CoreSession): Promise<void>;
  /**
   * `hostlink.automations.reconcile`, before the end (§5.28 step 3). `first`: the policy and the
   * credentials, without which an install could do nothing.
   */
  reconcile(session: CoreSession, first: () => Promise<void>): Promise<void>;
  /** The same after a change. `first` goes to the host even when the installs are as they were. */
  deliver(session: CoreSession, first: () => Promise<void>): Promise<void>;
}

export interface AutonomyDeps {
  db: Db;
  clock: Clock;
  feed: ChangeFeed;
  events: EventStore;
  domainBus: DomainBus;
  logger: Logger;
  rows: HostRows;
  cores: Pick<CoreLinks, 'current'>;
  vault: DesktopVault;
  installs: HostInstalls;
  /** What the person's rules say now, for the agents that may run there. */
  policy(hostId: string, agentIds: readonly string[], at: number): PolicySnapshotV1;
  /** The port that a listener for webhooks takes, here and on every host. */
  webhookPort(): number;
  /** The budgets that apply, whole. The share of the host is taken here. */
  budgets(hostId: string, agentIds: readonly string[]): HostBudgets;
  grants: {
    of(hostId: string): HostGrant[];
    /** At the vendor, and it is owed there while that fails. */
    revoke(grantId: string, signal: AbortSignal): Promise<boolean>;
  };
  /** Where the person changes a credential at its vendor. */
  vendorOf?(ref: string): { vendor: string; rotateUrl?: string } | undefined;
  /** The service that starts the Core of a host with the host (§5.33.5). */
  boot?: BootAccess;
  /** The devices that may answer this host, before the policy (§5.18.1). */
  room?: {
    send(session: CoreSession): Promise<void>;
    off(tx: WriteTx, hostId: string): void;
    view(hostId: string): { id: string; attached: boolean } | null;
  };
  /** Ends the link and everything that this computer keeps to open one. */
  giveUp(tx: WriteTx, row: HostRow): void;
  dropLink(hostId: string): void;
  reachable(hostId: string): boolean;
  /** Why the removal of Koda there stopped, while it is owed (§5.23). */
  cleanupError?(hostId: string): HostOwedView['cleanupError'];
  /** Another machine than the one with its Koda answers (§5.23.1). */
  astray?(hostId: string): boolean;
  /** Opens a connection when there is none, once. */
  meet(hostId: string): void;
  killEngaged(): boolean;
  /** The kill switch of the host itself is on (§5.26). */
  ownSwitch(hostId: string): boolean;
}
