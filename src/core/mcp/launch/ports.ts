import type { Principal } from '@koda/contracts/principal';
import type { IndexSigning } from '../tools/projection';
import type { WriteTx } from '../../db';
import type { McpServerDraft } from '@koda/contracts/entities/mcp';
import type { RandomSource, IdGenerator } from '../../kernel';
import type { EgressListener } from '../../egress-proxy';
import type { Sandbox } from '../../sandbox';
import type { ConnectionTransport } from '../../provider-net';
import type { McpAuthorization, McpDialer, McpLauncher, McpPeer, McpServerPolicy } from '../ports';
import type { RuntimeTarget } from '../runtime-pins';
import type { CommandDeps } from './commands';
import type { Credentials } from './fields';
import type { Package, Replay } from './package-pin';
import type { Preview } from './prepare';
import type { HostServer } from './remote/ports';
import type { masked } from './views';
import type { Store, Locks, Pins } from './records';

export interface AccountBinding {
  draft: McpServerDraft;
  headers: Headers;
  env: Record<string, string>;
  /** Variables of the catalogue. They are no credentials, so nothing masks them in an answer. */
  settings?: Readonly<Record<string, string>> | undefined;
  integrity?: string | undefined;
  secretUrl?: string | undefined;
}
export interface LaunchManager extends McpLauncher {
  stageAccount<T>(
    accountId: string,
    binding: AccountBinding,
    probe: (peer: McpPeer, signal: AbortSignal) => Promise<T>,
    signal: AbortSignal,
  ): Promise<{
    value: T;
    commit(tx: WriteTx, accountId: string): { serverId: string; created: boolean };
    close(): Promise<void>;
  }>;
  removeAgentServers(agentId: string, actor: Principal): Promise<void>;
  stopAccount(accountId: string): Promise<void>;
  /** Whether the account has a server: its tools were listed once. */
  hasAccount(accountId: string): boolean;
  removeAccount(tx: WriteTx, accountId: string): void;
  oauthServer(
    serverId: string,
  ): Promise<{ resource: string; allowedOrigins: readonly string[]; configHash: string }>;
  confirmOAuthOrigin(serverId: string, configHash: string, origin: string): Promise<string>;
}
/** Servers on an SSH host (L15 §5.15). Each function rejects with `host.…` when it is not there. */
export interface HostLaunch {
  review(
    draft: McpServerDraft,
    id: string,
    signal: AbortSignal,
    /** The reviewed launch of the same server on the same host. Its pins hold for the same one. */
    prior?: { launch: McpServerDraft['launch']; pins: Pins },
  ): Promise<{
    launch: NonNullable<McpServerDraft['launch']>;
    /** Arguments that go before those of the draft. */
    before?: readonly string[];
    cwd?: string;
    pins: Pins;
    preview?: Preview;
  }>;
  install(
    hostId: string,
    pkg: Package,
    id: string,
    signal: AbortSignal,
    scripts: boolean,
    replay?: Replay,
  ): Promise<Preview>;
  start(
    server: { id: string; config: ReturnType<typeof masked>; pins: Pins },
    values: { args: string[]; env: Record<string, string> },
    installed: Preview | undefined,
    signal: AbortSignal,
  ): Promise<HostServer>;
}
export interface McpLauncherDeps extends CommandDeps, Store, Credentials {
  signing?: IndexSigning &
    Required<Pick<IndexSigning, 'effective'>> & {
      verifyStored(table: string, key: string): boolean;
    };
  accountBinding?(id: string, signal: AbortSignal): Promise<AccountBinding>;
  ids: IdGenerator;
  random: RandomSource;
  logs: string;
  home: string;
  /** Optional canonical boundary for isolated import fixtures. */
  importRoot?: string;
  locks: Locks;
  transport: ConnectionTransport;
  target: RuntimeTarget;
  preferManaged(): boolean;
  /** On a host, the runtimes that its desktop left there (L24b §5.34). */
  kept?(kind: 'node' | 'uv'): { command: string; version: string } | undefined;
  sandbox: Pick<Sandbox, 'status' | 'reason'>;
  openEgress(
    serverId: string,
    hosts: readonly string[],
  ): Promise<Pick<EgressListener, 'port' | 'proxyUrl' | 'close'>>;
  authorization: Pick<McpAuthorization, 'headers' | 'revoke'>;
  dialer: McpDialer;
  listDraftTools(
    peer: McpPeer,
    signal: AbortSignal,
  ): Promise<{ name: string; description: string }[]>;
  onReady(peer: McpPeer, policy: McpServerPolicy): Promise<void>;
  onInvalidate(serverId: string): void;
  projects(): readonly { id: string; path: string }[];
  host?: HostLaunch;
}
