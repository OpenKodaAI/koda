import type { InstallContentV1 } from '@koda/contracts/link/automations';
import type { ChangeFeed, Db, EventStore, WriteTx } from '../../db';
import type { Clock, DomainBus, IdGenerator, Logger } from '../../kernel';
import type { Blobs } from '../../storage';
import type { HostWork } from '../../work/hosts';
import type { CoreLinks, CoreSession } from '../link/ports';
import type { SyncRows } from '../link/sync-row';
import type { VaultWant } from '../vault';

/** What this desktop needs to keep its automations on hosts (L24b §4.8, §5.33.4). */

/** Everything of an install, made from what the automation and its agents are now. */
export interface Built {
  content: InstallContentV1;
  /** The credentials that it names. The scope is the automation. */
  wants: Omit<VaultWant, 'scope'>[];
}

export interface InstallsDeps {
  db: Db;
  clock: Clock;
  ids: IdGenerator;
  logger: Logger;
  feed: ChangeFeed;
  events: EventStore;
  domainBus: DomainBus;
  cores: Pick<CoreLinks, 'current' | 'step'>;
  sync: SyncRows;
  blobs: Pick<Blobs, 'put' | 'removeRef' | 'info' | 'pathOf'>;
  runs: {
    /** Files that a content names go first. */
    push(session: CoreSession, blobIds: readonly string[]): Promise<void>;
    /** The runs of the host, what they cost and their logs, up to what it has now. */
    catchUp(session: CoreSession): Promise<void>;
  };
  build(
    install: { installId: string; automationId: string; hostId: string },
    files: {
      keep(bytes: Uint8Array): Promise<string>;
      /** One that it kept before. False when it is not here any more. */
      again(blobId: string): boolean;
    },
  ): Promise<Built>;
  vault: { want(tx: WriteTx, hostId: string, wants: readonly VaultWant[]): void };
  /** Their entries leave by what the module of integrations decides (L16 §5.11). */
  accounts: { settle(hostId: string, refs: ReadonlySet<string>): void };
  /** Where the listener of the host is reached, and for how long an install may go without us. */
  host(hostId: string): { webhookBase: string | null; leaseMs: number | null } | undefined;
  /** Late: the automations are built after the hosts. */
  work(): HostWork;
  /** The policy, the credentials and the installs of a host go out again, in that order. */
  deliver(hostId: string): void;
}
