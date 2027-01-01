import type { Client } from '@modelcontextprotocol/client';
import type { ConnectionCaller, McpService } from '@koda/contracts/rpc/connection-service';
import type { McpScope } from '@koda/contracts/entities/mcp';
import type { IntegrationEntry } from '@koda/contracts/integration-catalogue';
import type { SpawnedProcess } from '../processes';
import type { WipeOutcome } from '../storage';

export type { McpService };
export type McpLaunchService = Pick<
  McpService,
  | 'listServers'
  | 'getServer'
  | 'createServer'
  | 'updateServer'
  | 'removeServer'
  | 'consent'
  | 'searchRegistry'
  | 'scanImports'
  | 'applyImport'
  | 'listRuntimes'
  | 'installRuntime'
  | 'removeRuntime'
  | 'runtimeJob'
  | 'start'
  | 'stop'
  | 'restart'
  | 'logs'
  | 'testDraft'
>;
export type McpAuthorizationService = Pick<
  McpService,
  'startAuth' | 'confirmAuthIssuer' | 'provideAuthClient' | 'cancelAuth' | 'authFlow'
>;
export type McpToolService = Omit<
  McpService,
  keyof McpLaunchService | keyof McpAuthorizationService
>;

export type AuthOwner = { serverId: string } | { accountId: string };
export interface McpAuthTarget {
  peer?: Pick<McpServerPolicy, 'serverId' | 'configHash'> | undefined;
  resource: string;
  owner: AuthOwner;
  entry?: IntegrationEntry | undefined;
  scopes?: readonly string[] | undefined;
}
export interface McpAuthorization extends McpAuthorizationService {
  authorize(target: McpAuthTarget, caller: ConnectionCaller): Promise<{ flowId: string }>;
  /** Only the transport may apply these headers to the exact reviewed endpoint. */
  headers(target: McpAuthTarget, signal?: AbortSignal): Promise<Headers>;
  refresh(target: McpAuthTarget, rejected: Headers, signal?: AbortSignal): Promise<Headers>;
  revoke(owner: AuthOwner): Promise<boolean>;
  revokeAll(): Promise<WipeOutcome>;
  close(): Promise<void>;
}

export interface McpServerPolicy {
  serverId: string;
  name: string;
  scope: McpScope;
  configHash: string;
  callTimeoutMs: number;
  concurrency: number;
  accountId?: string | undefined;
  hostId?: string | undefined;
}
export type McpEndpoint =
  | { transport: 'stdio'; child: SpawnedProcess }
  | { transport: 'http'; url: string; headers: Headers; oauth: boolean };

export interface McpPeer {
  client: Client;
  protocolVersion: string;
  close(): Promise<void>;
}
export interface McpDialer {
  connect(policy: McpServerPolicy, endpoint: McpEndpoint, signal: AbortSignal): Promise<McpPeer>;
}

export interface McpLauncher extends McpLaunchService {
  /** Preview may start a consented disabled server. Use requires an enabled one. */
  acquire(
    serverId: string,
    reason: 'preview' | 'use',
    signal?: AbortSignal,
  ): Promise<{
    peer: McpPeer;
    policy: McpServerPolicy;
    release(): void;
  }>;
  /** A config change or a stop invalidates held previews and leases. */
  invalidate(serverId: string): Promise<void>;
  stopAll(): Promise<void>;
  /** Ends every server on this host, before Koda is taken off it (L24b §5.23). */
  stopHost(hostId: string): Promise<void>;
  close(): Promise<void>;
}

export type InternalMcpCall = ({ serverId: string } | { integrationAccountId: string }) & {
  tool: string;
  args: Record<string, unknown>;
  purpose: string;
  signal?: AbortSignal | undefined;
};
export interface McpPort {
  callInternal(input: InternalMcpCall): Promise<unknown>;
  revokeAll(): Promise<WipeOutcome>;
  stopAll(): Promise<void>;
  close(): Promise<void>;
}
