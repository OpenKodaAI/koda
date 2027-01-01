import type { hostServesContract, LinkMeta } from '@koda/contracts/link';
import type { desktopServesContract } from '@koda/contracts/link';
import type { WriteTx } from '../../db';
import type { LinkClient, LinkServices } from '../../link';
import type { KodaErrorCode } from '../../kernel';
import type { CoreLinkState } from './table';

export type HostCalls = LinkClient<typeof hostServesContract>;
export type HomeServices = LinkServices<(typeof desktopServesContract)['home']>;
export type HostHello = Awaited<ReturnType<HostCalls['hostlink']['hello']>>;

/** One open link. The next one after a cut is another object, so no call goes to the wrong one. */
export interface CoreSession {
  readonly hostId: string;
  readonly namespace: string;
  /** Typed calls. On a frozen link only those of `system.v1` have an answer. */
  readonly call: HostCalls;
  /** What the host said in its challenge, with its proof. */
  readonly meta: LinkMeta;
  readonly contractVersion: string;
  /** Aborted when the link ends. */
  readonly signal: AbortSignal;
  /** Resolves when the steps of L24b §5.28 are done, and rejects when the link ended before that. */
  readonly ready: Promise<void>;
  /** Ends the link. The next attempt follows the back-off. */
  drop(): void;
}

/**
 * One step after the handshake (L24b §5.28). They run in the order of their numbers. A step that
 * throws ends the link, and the next link starts with the first step again. What concerns one item
 * alone is recorded on the item by the step itself.
 */
export interface ReconnectStep {
  number: 2 | 3 | 4 | 5 | 6 | 7 | 8 | 9 | 10 | 11;
  name: string;
  run(session: CoreSession, hello: HostHello): Promise<void>;
}

/** Work of the last link with a host that Koda leaves, after what the steps read (L24b §5.23). */
export type Parting = (session: CoreSession) => Promise<void>;

/** The database of a host is another one than before. Runs in one transaction with the rest. */
export type NewDataDirectory = (tx: WriteTx, hostId: string) => void;

export interface CoreLinkStatus {
  state: CoreLinkState;
  error: KodaErrorCode | null;
}

/** The links with the Cores of hosts, as the rest of the Core uses them. */
export interface CoreLinks {
  status(hostId: string): CoreLinkStatus;
  /** Set from `linked` on, also while the steps still run. */
  current(hostId: string): CoreSession | undefined;
  /** Set only while the link is frozen (L24b §5.22). */
  frozen(hostId: string): CoreSession | undefined;
  onStatus(
    listener: (hostId: string, now: CoreLinkStatus, before: CoreLinkStatus) => void,
  ): () => void;
  /** Steps are given before the first link. */
  step(step: ReconnectStep): void;
  parting(work: Parting): void;
  onNewDataDirectory(listener: NewDataDirectory): void;
}
