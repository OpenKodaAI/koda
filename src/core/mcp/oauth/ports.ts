import type { IntegrationAuthMethod } from '@koda/contracts/integration-catalogue';
import type { ConnectionCaller } from '@koda/contracts/rpc/connection-service';
import type { ChangeFeed, Db, EventStore, WriteTx } from '../../db';
import type { Clock, IdGenerator, Logger } from '../../kernel';
import type { OAuthListener, OAuthTransport } from '../../provider-net';
import type { Secrets } from '../../secrets';
import type { AuthOwner, McpAuthTarget, McpAuthorization } from '../ports';

export interface McpSignInAttempt {
  signal: AbortSignal;
  scopes: readonly string[];
  check(issuer: string): void;
  commit(tx: WriteTx, owner: AuthOwner, issuer: string): void;
  cancel(): void;
}
export interface McpAuthorizationDeps {
  expireAccount?(tx: WriteTx, accountId: string, grantId: string): void;
  signIn?(target: McpAuthTarget, caller: ConnectionCaller): McpSignInAttempt | undefined;
  db: Db;
  feed: ChangeFeed;
  clock: Clock;
  ids: IdGenerator;
  events: EventStore;
  logger: Logger;
  secrets: Pick<Secrets, 'api' | 'store'>;
  net: OAuthTransport;
  listen: OAuthListener;
  openExternal(url: string, source: 'server'): Promise<void>;
  random(size: number): Uint8Array;
  oauthServer(
    serverId: string,
  ): Promise<{ resource: string; allowedOrigins: readonly string[]; configHash: string }>;
  confirmOAuthOrigin(serverId: string, configHash: string, origin: string): Promise<string>;
  accountDraft?(
    input: { integrationId: string; accountId?: string | undefined },
    caller: ConnectionCaller,
  ): Promise<McpAuthTarget>;
  testCimdUrl?: string | undefined;
  /** The secret that came with the public id of an app of this build (L16 §5.3.1). */
  suppliedSecret?(clientId: string): string | undefined;
}
export interface AdoptedGrant {
  grantId: string;
  clientId: string;
  scope: string;
  expiresAt: number | null;
}
export type OAuthMethod = Extract<
  IntegrationAuthMethod,
  { type: 'oauth-mcp' | 'oauth-pkce' | 'byo-oauth' }
>;
export type DeviceMethod = Extract<IntegrationAuthMethod, { type: 'device' }>;
export interface OAuthManager extends McpAuthorization {
  checkChallenge(target: McpAuthTarget, sent: Headers, status: 401 | 403): boolean;
  revokeOnly(owner: AuthOwner, signal: AbortSignal): Promise<boolean>;
  detach(tx: WriteTx, accountId: string): void;
  stageDevice(
    target: McpAuthTarget,
    method: DeviceMethod,
    response: Response,
    caller: ConnectionCaller,
  ): Promise<{ flowId: string }>;
  authorizeAccount(
    target: McpAuthTarget,
    method: OAuthMethod,
    caller: ConnectionCaller,
  ): Promise<{ flowId: string }>;
  pendingHeaders(flowId: string, resource: string, caller: ConnectionCaller): Headers;
  adopt<T>(
    flowId: string,
    accountId: string,
    caller: ConnectionCaller,
    commit: (tx: WriteTx, grant: AdoptedGrant) => T,
  ): Promise<T>;
  discard(flowId: string, caller: ConnectionCaller): Promise<void>;
  cancelClient(clientId: string): Promise<void>;
}
