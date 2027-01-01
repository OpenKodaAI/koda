import type { HostMetrics } from '@koda/contracts/entities/host-capabilities';
import type { HostOwedViewSchema } from '@koda/contracts/entities/hosts';
import type * as z from 'zod';
import type { KodaErrorCode } from '@koda/contracts/errors';
import type { Principal } from '@koda/contracts/principal';
import type { probeHost } from '../probe';
import type { CommandResult, WriteTx } from '../../db';
import type { Logger } from '../../kernel';
import type { FormAccess, QuestionForms, SecretStore } from '../../secrets';
import type { HostLink } from '../ports';
import type { Attempts, ConnectionManager } from '../ssh';
import type { createLinkRecords, RecordDeps } from './records';
import type { HostRow } from './rows';
import type { HostDetailView } from './views';

/** What the registry of hosts needs. The composition fills it (L24b §4, `core/api/compose`). */

export type HostOwedView = z.infer<typeof HostOwedViewSchema>;

export interface HostWork {
  /** Runs that work on the host now, and worktrees whose folder is on it. */
  of(hostId: string): {
    runs: number;
    /** The runs among them that this Core does itself over the connection. */
    own: number;
    worktrees: number;
  };
}

/** Why what Koda had on a host is not its own any more. */
export type LeaveReason = 'namespace_reset' | 'host_removed' | 'mode_changed';

/**
 * Reads what a Core there did meanwhile, and then removes what this desktop has on the host. Throws
 * while it is not all gone.
 */
export type RemoveFromHost = (link: HostLink, signal: AbortSignal) => Promise<void>;

export interface RegistryDeps extends RecordDeps {
  records: ReturnType<typeof createLinkRecords>;
  links: ConnectionManager;
  attempts: Attempts;
  secrets: Pick<SecretStore, 'claimForm' | 'peekForm' | 'deleteOwned'> & FormAccess;
  questions: QuestionForms;
  work: HostWork;
  /** The last numbers of a host that is online. */
  metrics?(hostId: string): HostMetrics | undefined;
  probe(link: HostLink, signal?: AbortSignal): ReturnType<typeof probeHost>;
  remove: RemoveFromHost;
  /** One transaction that also ends what other modules keep about the host (R72). */
  forgetting?(hostId: string, commit: (tx: WriteTx) => void): Promise<void>;
  /** What Koda had on the host is not its own any more, in the transaction that says so. */
  left?(tx: WriteTx, hostId: string, reason: LeaveReason): void;
  /** Koda is to leave the host, in the transaction that says so. Nothing there is gone yet. */
  leaving?(tx: WriteTx, hostId: string): void;
  /** A person asked for this host, and it is online. */
  asked?(hostId: string): void;
  /** The runtimes that this version could bring to the host (L24b §5.34). */
  runtimes?(row: HostRow): HostDetailView['offeredRuntimes'];
  /** Why the Koda on a host does not answer, while SSH does. */
  coreError?(hostId: string): KodaErrorCode | null;
  /** Automations that the host fires by itself. */
  installs?(hostId: string): number;
  /** The kill switch of the host itself is on (§5.26). */
  killSwitchOn?(hostId: string): boolean;
  /** What a host still has or is owed, when it has a Core of its own (§5.23). */
  owed?(row: HostRow, reachable: boolean): HostOwedView;
  /** The Koda there works alone, or still has something that only it can give back (§5.33). */
  holds?(row: HostRow): boolean;
  /** Modes that this version can serve. */
  modes: readonly ('agentless' | 'remote-core')[];
  home: string;
  random(size: number): Uint8Array;
  /** The name of this computer, for its own row. */
  localName: string;
  logger: Logger;
}

export interface Caller {
  principal: Principal;
  clientId: string;
  signal?: AbortSignal | undefined;
}

/** One transaction for a command, so the idempotency row of the API commits with it. */
export const command = <T>(deps: RegistryDeps, fn: (tx: WriteTx) => T): CommandResult<T> =>
  deps.db.write((tx) => ({ value: fn(tx), changeSeq: deps.feed.head() }));
