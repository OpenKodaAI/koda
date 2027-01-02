import type { IntegrationEntry } from '@koda/contracts/integration-catalogue';
import type {
  ConnectMethod,
  ConnectMode,
  IntegrationGrantView,
} from '@koda/contracts/entities/integrations';
import type { ConnectionCaller, IntegrationsService } from '@koda/contracts/rpc/connection-service';

export type { IntegrationsService };
export type IntegrationPolicyService = Pick<
  IntegrationsService,
  'setAccountAgents' | 'setAgentAccess' | 'setScopeEnabled' | 'setApiCredential'
>;
export type IntegrationHostService = Pick<
  IntegrationsService,
  'setAllowOnHosts' | 'authorizeHost' | 'revokeHostGrant' | 'confirmHostGrantRevoked'
>;
/** What the person clicks on the card of a service, which needs the messages too (L16 §5.14). */
export type IntegrationActionService = Pick<IntegrationsService, 'act'>;
export type IntegrationAccountService = Omit<
  IntegrationsService,
  keyof IntegrationPolicyService | keyof IntegrationHostService | keyof IntegrationActionService
>;

export interface IntegrationCataloguePort {
  readonly delivery?: 'm5' | 'm6' | 'm7';
  readonly ready?: ReadonlySet<string>;
  entries(): readonly IntegrationEntry[];
  get(id: string): IntegrationEntry;
  methods(id: string, mode: ConnectMode, caller: ConnectionCaller): Promise<ConnectMethod[]>;
}
export interface IntegrationAccessRows {
  membership(id: string, accountId: string): { agentIds: readonly string[] } | undefined;
  grant(id: string, agentId: string): IntegrationGrantView | undefined;
}
export interface IntegrationIdentity {
  externalId: string;
  name: string;
  handle: string;
  avatarUrl?: string | undefined;
  site?: string | undefined;
  scopes?: readonly string[] | undefined;
}
