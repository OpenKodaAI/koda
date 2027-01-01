import type { HostWay } from '@koda/contracts/entities/automations';
import type { IntegrationHostGrant, IntegrationView } from '@koda/contracts/entities/integrations';
import type { ConnectionCaller } from '@koda/contracts/rpc/connection-service';
import type { ChangeFeed, Db, EventStore, WriteTx } from '../../db';
import type { Clock, DomainBus, IdGenerator } from '../../kernel';
import type { Secrets } from '../../secrets';
import type { AccountContext } from '../accounts/ports';
import type { IntegrationCataloguePort, IntegrationHostService } from '../ports';

export interface HostTarget {
  id: string;
  accountId: string;
  hostId: string;
}
export interface HostRun extends HostTarget {
  runId: string;
  agentId: string;
  tool: string;
}
export type HostRoute = { via: 'home' } | { via: 'host'; ref: string };
export interface HostOwed extends IntegrationHostGrant {
  accountLabel: string;
  integrationId: string;
}

export interface HostRegistration {
  externalId: string;
  issuer: string;
  resource: string;
  clientId: string;
  refreshToken: string;
  accessExpiresAt: number;
}
export interface HostPolicy {
  manageUrl: string;
  tokenUrl: string;
  revocation: 'manual' | 'endpoint';
}
export interface HostAuthorization {
  /** Reviewed release policy. Endpoint requires evidence it only revokes one family. */
  policy(id: string): HostPolicy | undefined;
  /** The account flow owns progress, cancellation and disposal of unaccepted grants. */
  start(
    target: HostTarget,
    caller: ConnectionCaller,
    accept: (grant: HostRegistration, signal: AbortSignal) => Promise<void>,
  ): Promise<{ flowId: string }>;
  revoke(
    input: { id: string; clientId: string; refreshToken: string; tokenUrl: string },
    signal: AbortSignal,
  ): Promise<boolean>;
}
type Credential = { ref: string; kind: 'integration'; value: string; expiresAt?: number };
type VaultPut = { ref: string; value: string; scope: string[] } & (
  | { kind: 'copy'; grantId: string }
  | {
      kind: 'oauth-grant';
      oauth: { grantId: string; tokenUrl: string; client: string; accessExpiresAt: number };
    }
);
export type HostDelivery =
  | { method: 'hostlink.runs.credentials'; input: { runId: string; credentials: Credential[] } }
  | { method: 'hostlink.vault.put'; input: VaultPut };

export interface IntegrationHostLink {
  /**
   * Only trusted, locally installed automation ids: those whose content names one of the entries.
   * Undefined for a host that does not run on its own.
   */
  inspect(
    hostId: string,
    refs: readonly string[],
  ):
    | {
        hostId: string;
        encrypted: true;
        online: boolean;
        installed: boolean;
        scope: string[];
        vault: 'ready' | 'host_key_mismatch' | 'key_file_insecure' | 'orphan_deleted';
      }
    | undefined;
  /** Fail on any change of peer or session between inspection and dispatch. */
  send(hostId: string, payload: HostDelivery, signal: AbortSignal): Promise<{ ok: boolean }>;
  /** Every entry that was sent for this grant. */
  queueDelete(tx: WriteTx, hostId: string, grantId: string): void;
  /** What the host has belongs to other automations than those that use the account now. */
  rescoped?(hostId: string, grantId: string, scope: readonly string[]): boolean;
  /**
   * Whether an automation that is on this host has the account in its trigger, or an agent that may
   * use it. The API credential of an account is for triggers only.
   */
  uses?(hostId: string, accountId: string, credential: 'sign-in' | 'api'): boolean;
}
export interface IntegrationHostDeps {
  db: Db;
  feed: ChangeFeed;
  events: EventStore;
  domainBus: DomainBus;
  clock: Clock;
  ids: IdGenerator;
  secrets: Pick<Secrets, 'api' | 'store'>;
  random(size: number): Uint8Array;
  catalogue: IntegrationCataloguePort;
  view(id: string): IntegrationView;
  /** The values of an account, as a call of its connector would use them. */
  context(
    accountId: string,
    signal: AbortSignal,
  ): Promise<Pick<AccountContext, 'fields' | 'token'>>;
  link?: IntegrationHostLink;
  authorization?: HostAuthorization;
  /** Check the actual signed grant, tool, scope, account and run at dispatch. */
  runAccess?(run: HostRun): boolean;
  headers?(
    target: { owner: { accountId: string }; resource: string },
    signal: AbortSignal,
  ): Promise<Headers>;
}
/** An account as a run takes it to a host. */
export interface HostAccount {
  /** The place in the sign-in methods of the catalogue. */
  method: number;
  label: string;
  externalId: string;
  baseUrl?: string;
  region?: string;
  /** One reference for each value. Empty when nothing of it may leave this computer. */
  credentials: { field: string; ref: string }[];
  /** The separate API credential, only for a host that runs on its own and may have it (§5.13). */
  api?: { ref: string; scopes: string[]; origins: string[] };
}
export interface HostLending {
  /**
   * What the account does on a host that works alone. `events`: its API credential reads the events
   * of a trigger there, and nobody there needs its sign-in (§5.13).
   */
  onHost(target: HostTarget, use: 'tools' | 'events'): { label: string; way: HostWay };
  /**
   * `alone`: the host for one of whose own runs it is. Nobody lends a value there, so it is the
   * grant of that host or a copy (§5.11).
   */
  describe(integrationId: string, accountId: string, alone?: string): HostAccount | undefined;
  values(
    integrationId: string,
    accountId: string,
    signal: AbortSignal,
  ): Promise<{ ref: string; value: string; expiresAt?: number }[]>;
  /** The separate API credential. No run gets it, so it is not one of those above. */
  apiValue(integrationId: string, accountId: string): { ref: string; value: string }[];
}
export interface IntegrationHostManager extends IntegrationHostService {
  lending: HostLending;
  revokeHost(grantId: string, signal: AbortSignal): Promise<boolean>;
  revokeAccount(accountId: string, signal: AbortSignal): Promise<boolean>;
  /** The account goes: whatever its grants are owed at the vendor, no host keeps an entry. */
  accountRemoving(tx: WriteTx, accountId: string): void;
  revokeAll(signal: AbortSignal): Promise<boolean>;
  grants(accountId: string): IntegrationHostGrant[];
  owed(): HostOwed[];
  /** Every grant and copy that is not revoked, also of an account that is gone. */
  ofHost(hostId: string): HostOwed[];
  cancelClient(clientId: string): void;
  reconnect(hostId: string, signal: AbortSignal): Promise<void>;
  /**
   * The entries that the installs of a host name now. Each account with "Allow on hosts" gets a
   * record of its copy, and what no automation there uses any more is revoked.
   */
  settle(hostId: string, refs: ReadonlySet<string>): void;
  route(run: HostRun, signal: AbortSignal): Promise<HostRoute>;
}
