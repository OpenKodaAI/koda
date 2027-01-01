import type { ToolClass } from '@koda/contracts/entities/tool';
import type { IntegrationAccessRows } from '../ports';
import type { IntegrationView } from '@koda/contracts/entities/integrations';
import type { SecretRef } from '@koda/contracts/entities/vault';
import type { Principal } from '@koda/contracts/principal';
import type { ChangeFeed, Db, EventStore, WriteTx } from '../../db';
import type { Clock, DomainBus, Logger } from '../../kernel';
import type { CoveredChange, SecretStore } from '../../secrets';
import type { IntegrationCataloguePort } from '../ports';

type Values = Readonly<Record<string, string | number | null>>;
export interface GrantSigning {
  unlocked(): boolean;
  prepare(changes: readonly CoveredChange[]): Promise<unknown>;
  effective(table: string, key: string): Values | null | undefined;
  macOf(table: string, key: string, values: Values, tx: WriteTx, ticket: unknown): string;
  narrowLocked(tx: WriteTx, table: string, key: string, values: Values, by: Principal): void;
  remove<T>(
    keys: (conn: WriteTx['conn']) => readonly { table: string; key: string }[],
    by: Principal,
    commit: (tx: WriteTx) => T,
  ): Promise<T>;
}
export interface PolicyStore {
  db: Db;
  feed: ChangeFeed;
  clock: Clock;
  events: EventStore;
  bus: DomainBus;
  catalogue: IntegrationCataloguePort;
  view(id: string): IntegrationView;
}
export interface GrantDeps extends PolicyStore {
  signing: GrantSigning;
}
export interface CredentialDeps extends Pick<PolicyStore, 'db' | 'feed' | 'catalogue'> {
  secrets: Pick<SecretStore, 'peekForm' | 'claimForm' | 'deleteOwned'>;
  probeApi(input: {
    id: string;
    accountId: string;
    ref: SecretRef;
    signal: AbortSignal | undefined;
  }): Promise<{ externalId: string; scopes: readonly string[]; allowedOrigins: readonly string[] }>;
}
export interface IntegrationPolicyDeps extends GrantDeps, CredentialDeps {
  logger: Logger;
  untrusted(text: string, source: string): string;
}

export interface PolicyTool {
  id: string;
  agentId: string;
  name: string;
  schema: Record<string, unknown>;
  definitionHash?: string;
  classes?: readonly ToolClass[];
  deliveringAccountId?: string;
  pinnedAccountId?: string;
}
export interface IntegrationClassification {
  classes: ToolClass[];
  scopeIds: string[];
  enabled: boolean;
  readOnly: boolean;
  replyTool: boolean;
  recipientArgs: string[];
  taints: true;
}
export interface RoutingDeps
  extends
    Pick<IntegrationPolicyDeps, 'logger' | 'db' | 'catalogue' | 'clock' | 'untrusted'>,
    Pick<IntegrationAccessRows, 'grant'> {
  scopeEnabled(id: string, scopeId: string): boolean;
}
