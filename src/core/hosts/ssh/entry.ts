import type { HostLinkState } from '@koda/contracts/views/hosts';
import type { KodaErrorCode } from '../../kernel';
import type { HostLink, LinkStatus } from '../ports';
import type { HostRecord, LinkBlock } from '../record';
import { LinkFailure, type NeedReason } from './failure';
import { STATE_OF, hostStatusOf } from './link-state';
import type { Hop } from './target';
import type { CheckedKey } from './trust';

/** What the manager keeps about one host while the Core runs (L24b §4.1). */

export interface Entry {
  readonly id: string;
  state: HostLinkState;
  /** Attempts that failed one after another. */
  attempts: number;
  error: KodaErrorCode | null;
  /** The jump host that this one waits for. Its state is not written to this host. */
  via: string | null;
  up: { link: HostLink; used(): number; end(): void } | undefined;
  running: { promise: Promise<HostLink>; abort: AbortController } | undefined;
  holds: number;
  /** The key of the last attempt or test, so that a yes is for the key that was on the screen. */
  shown: CheckedKey | undefined;
  cancelRetry: (() => void) | undefined;
  cancelClose: (() => void) | undefined;
}

export const newEntry = (host: HostRecord): Entry => ({
  id: host.id,
  state: host.linkBlock ? STATE_OF[host.linkBlock] : 'idle',
  attempts: 0,
  error: host.lastError,
  via: null,
  up: undefined,
  running: undefined,
  holds: 0,
  shown: undefined,
  cancelRetry: undefined,
  cancelClose: undefined,
});

export const statusOf = ({ state, error, via }: Entry): LinkStatus => ({ state, error, via });
export const shortStatus = ({ state, attempts }: Entry) => hostStatusOf(state, attempts);

/** States that only a person ends. A host behind a jump host in one of them is in it too. */
export const WAITS: ReadonlySet<HostLinkState> = new Set<HostLinkState>([
  'awaiting_trust',
  'blocked',
  'failed',
  'needs_user',
]);

const EVENT_OF = {
  awaiting_trust: ['key-unknown', 'host.untrusted_key'],
  blocked: ['key-mismatch', 'host.key_mismatch'],
  failed: ['auth-rejected', 'host.auth_failed'],
  needs_user: ['needs-user', 'host.secret_missing'],
  backoff: ['lost', 'host.unreachable'],
} as const;

/** Why a host that waits is not tried now. */
export function refusal({ state, error, via }: Entry): LinkFailure | undefined {
  if (!(state in EVENT_OF)) return undefined;
  const [event, code] = EVENT_OF[state as keyof typeof EVENT_OF];
  return new LinkFailure(event, error ?? code, via === null ? {} : { via });
}

/** What a restart must know. A field that is absent stays as it is. */
export interface LinkPatch {
  linkBlock?: LinkBlock | null;
  lastError?: KodaErrorCode | null;
  lastSeenAt?: number;
  platform?: 'posix' | 'windows';
  /** Known to the user's own `ssh`, so confirmed (L24b §5.3 rule 3). */
  hostKey?: { alg: string; sha256: string };
}

/** What the rest of the Core hears, as the events of L24b §3.3. */
export type LinkNote =
  | {
      type: 'host.status_changed';
      from: ReturnType<typeof shortStatus>;
      to: ReturnType<typeof shortStatus>;
    }
  | { type: 'host.connected' }
  | { type: 'host.disconnected'; reason: DisconnectReason }
  | { type: 'host.needs_user'; reason: NeedReason }
  | { type: 'host.key_mismatch' };

/** `lost` is the only one that takes something from running work. */
export type DisconnectReason = 'lost' | 'unused' | 'edited' | 'disconnect' | 'shutdown';

/** The rows of hosts, as the links need them. */
export interface LinkRecords {
  get(id: string): HostRecord | undefined;
  /** Both in one transaction. */
  save(id: string, patch: LinkPatch, notes: readonly LinkNote[]): void;
  /** Makes the hidden row of a hop when there is none (L24b §5.2). */
  hop(hop: Hop, before: string | null): HostRecord;
}
