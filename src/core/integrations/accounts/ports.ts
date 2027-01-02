import type { PostgresConnector, PostgresContext } from '../postgres/ports';
import type { GrantSigning } from '../policy/ports';
import type {
  IntegrationAccountView,
  IntegrationHostGrant,
  IntegrationGrantView,
  IntegrationView,
} from '@koda/contracts/entities/integrations';
import type { McpToolView } from '@koda/contracts/entities/mcp';
import type { Principal } from '@koda/contracts/principal';
import type { ConnectionCaller } from '@koda/contracts/rpc/connection-service';
import type { ChangeFeed, Db, EventPublisher, WriteTx } from '../../db';
import type { Clock, IdGenerator } from '../../kernel';
import type { OAuthManager, AuthOwner, McpAuthTarget } from '../../mcp';
import type { OAuthTransport } from '../../provider-net';
import type { Secrets } from '../../secrets';
import type { Media } from '../../media';
import type { Blobs, WipeOutcome } from '../../storage';
import type {
  IntegrationAccountService,
  IntegrationCataloguePort,
  IntegrationIdentity,
} from '../ports';
import type { ActivityInput } from './activity';

export interface AccountContext {
  postgres?: PostgresContext | undefined;
  integrationId: string;
  accountId: string;
  methodIndex: number;
  token?: string | undefined;
  fields?: Readonly<Record<string, string>> | undefined;
  region?: string | undefined;
  configuredOrigin?: string | undefined;
  signal?: AbortSignal | undefined;
}
export interface Preview {
  identity?: IntegrationIdentity | undefined;
  tools: McpToolView[];
  commit(tx: WriteTx, accountId: string): void | McpToolView[];
  close(): Promise<void>;
}
export interface IntegrationAccountDeps extends EventPublisher {
  postgres?: PostgresConnector;
  signing?: Pick<GrantSigning, 'unlocked' | 'effective' | 'macOf' | 'prepare'>;
  reindex?(id: string): Promise<void>;
  db: Db;
  feed: ChangeFeed;
  clock: Clock;
  ids: IdGenerator;
  /** `held` on a host: every secret there is one that its desktop lent. */
  secrets: Pick<Secrets, 'api' | 'store' | 'redactor' | 'held'>;
  net: OAuthTransport;
  auth: Pick<
    OAuthManager,
    | 'authorizeAccount'
    | 'provideAuthClient'
    | 'stageDevice'
    | 'pendingHeaders'
    | 'authFlow'
    | 'cancelAuth'
    | 'adopt'
    | 'discard'
    | 'headers'
    | 'refresh'
    | 'revoke'
  > & {
    detach(tx: WriteTx, accountId: string): void;
    revokeOnly(owner: AuthOwner, signal: AbortSignal): Promise<boolean>;
  };
  catalogue: IntegrationCataloguePort;
  media: Pick<Media, 'fetchImage'>;
  blobs: Pick<Blobs, 'put' | 'removeRef'>;
  policy: {
    grants(id: string): IntegrationGrantView[];
    scopeEnabled(id: string, scopeId: string): boolean;
    requestedScopes(id: string): string[];
    removeAccount<T>(
      id: string,
      accountId: string,
      actor: Principal,
      commit: (tx: WriteTx) => T,
    ): Promise<T>;
  };
  native: {
    identity(ctx: AccountContext): Promise<IntegrationIdentity>;
    test(ctx: AccountContext): Promise<void>;
    revoke(ctx: AccountContext): Promise<'revoked' | 'manual' | 'cli'>;
  };
  /** The clipboard, if all of its text has this shape. Absent without a desktop. */
  clipboard?(shape: string): Promise<string | null>;
  cliToken(binary: 'gh' | 'glab', host: string, signal?: AbortSignal): Promise<string>;
  mcp: {
    stage(ctx: AccountContext, resource: string, caller: ConnectionCaller): Promise<Preview>;
    test(
      context: AccountContext,
      resource: string,
      signal: AbortSignal,
    ): Promise<IntegrationIdentity | void>;
    stop(accountId: string): Promise<void>;
    /** Whether the server of the account was seen and stored. Without this, it always was. */
    ready?(accountId: string): boolean;
  };
  owedHostGrants?(): readonly (IntegrationHostGrant & {
    accountLabel: string;
    integrationId: string;
  })[];
  revokeHost(grantId: string, signal: AbortSignal): Promise<boolean>;
  onAccountRemoving(tx: WriteTx, accountId: string): void;
  notify(
    tx: WriteTx,
    input: {
      integrationId: string;
      accountId: string;
      reason: string;
      revokeUrl?: string | undefined;
    },
  ): void;
}
export interface AccountManager extends IntegrationAccountService {
  accountDraft(
    input: { integrationId: string; accountId?: string | undefined },
    caller: ConnectionCaller,
  ): Promise<McpAuthTarget>;
  view(id: string): IntegrationView;
  account(id: string, accountId: string): IntegrationAccountView;
  activeSignal(accountId: string, caller: AbortSignal): AbortSignal;
  nativeContext(accountId: string, signal?: AbortSignal): Promise<AccountContext>;
  withActivity<T>(
    input: ActivityInput,
    run: () => Promise<T>,
    succeeded?: (value: T) => boolean,
  ): Promise<T>;
  getForgeCredential(
    input: {
      accountId: string;
      protocol: string;
      host: string;
    },
    caller?: AbortSignal,
  ): Promise<string | null>;
  checkIdle(): Promise<void>;
  review(accountId: string, document: unknown): void;
  revokeAll(): Promise<WipeOutcome>;
  cancelClient(clientId: string): Promise<void>;
  close(): Promise<void>;
}
