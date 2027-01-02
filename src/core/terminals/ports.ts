import type { TerminalView, TerminalSignInNotice } from '@koda/contracts/entities/terminals';
import type { Approval } from '@koda/contracts/entities/approval';
import type { CodeService, ConnectionCaller } from '@koda/contracts/rpc/connection-service';
import type { terminalContract } from '@koda/contracts/rpc/terminals';

export type TerminalService = Pick<CodeService, keyof typeof terminalContract>;
export interface SignInForwardRequest {
  readonly owner: 'sign-in';
  readonly hostId: string;
  readonly terminalId: string;
  readonly rootPid: number;
  readonly pgid: number;
  readonly pid: number;
  readonly address: '127.0.0.1' | '::1';
  readonly port: number;
  readonly connection: AbortSignal;
  readonly signal: AbortSignal;
}
export interface SignInForward {
  /** The adapter confirms this attempt only after binding the requested port. */
  readonly request: SignInForwardRequest;
  readonly bound: true;
  readonly localAddress: '127.0.0.1';
  readonly localPort: number;
  close(): void;
}
export interface SignInCallbacks {
  signal: AbortSignal;
  check(): void;
  forward(request: SignInForwardRequest): Promise<SignInForward>;
  busy(terminalId: string, port: number): void;
  clear(terminalId: string, port: number): void;
}
export interface SignInCommand {
  argv: readonly [string, ...string[]];
  cwd: string;
  /** L03 child environment, without credentials or the parent's environment. */
  env: Readonly<Record<string, string>>;
  /** The search path that found the program, on this computer (L05 §5.4). */
  path?: string;
  hostId?: string;
  prefill?: string;
  callbacks?: SignInCallbacks;
}
export interface ScriptCommand {
  kind: 'setup' | 'archive';
  worktreeId: string;
  commands: readonly string[];
  signal: AbortSignal;
}
export interface TerminalSessions {
  service: TerminalService;
  spawnForSignIn(command: SignInCommand): Promise<{ id: string; exited: Promise<number | null> }>;
  runScript(command: ScriptCommand): Promise<{ id: string; exitCode: number | null }>;
  current(id: string): TerminalView | undefined;
  signInNotice(notice: TerminalSignInNotice & { terminalId: string }): void;
  signInNoticeCleared(notice: { terminalId: string; port: number }): void;
  /** Sampled from process ownership. Null means the sampler is unavailable. */
  ports(): readonly number[] | null;
  activeCount(): number;
  /** Closes every tab of a host that Koda leaves (L24b §5.23). */
  closeHost(hostId: string): Promise<void>;
  /** The running shells on this machine. */
  pids(): readonly number[];
  listeners(): readonly DomainEvents['ports.changed'][] | null;
  /** The same for each host that is there, with its id (L24b §5.9). */
  hostListeners(): readonly DomainEvents['ports.changed'][];
  onPortsChanged(fn: () => void): () => void;
  close(): Promise<void>;
}
export type { PtyControl } from '../workspace';
import type { StreamingSpawner } from '../workspace';
export interface PtyBridge extends StreamingSpawner {
  visible?(): boolean;
  close(): void;
}
export interface PtyPort {
  postMessage(value: unknown): void;
  on(event: 'message', listener: (event: unknown) => void): void;
  on(event: 'close', listener: () => void): void;
  start?(): void;
  close(): void;
}

import type {
  Clock,
  DomainBus,
  DomainEvents,
  IdGenerator,
  EventBus,
  KernelEvents,
} from '../kernel';
import type { Db, ChangeFeed, SettingsRepository } from '../db';
import type { ProjectAccess, WorkingCopy } from '../code';
import type { Blobs } from '../storage';
import type { SecretRedactor } from '../secrets';
import type { Workspace } from '../workspace';
import type { Principal } from '@koda/contracts/principal';
export type TerminalProjects = Pick<ProjectAccess, 'resolve' | 'primary'> & {
  scriptTarget?(id: string): WorkingCopy;
};
export type TerminalAction =
  | {
      path: 'code.createTerminal';
      target: Readonly<Parameters<TerminalService['createTerminal']>[0]>;
    }
  | { path: 'code.restartTerminal' | 'code.killTerminal' | 'code.closeTerminal'; id: string }
  | { path: 'code.writeTerminal'; id: string; bytes: number };

type Decision = Pick<Approval, 'answer' | 'answeredBy'> & {
  verified?: true;
  /** Nobody answered in time. */
  expired?: true;
};
export type TerminalRequest = TerminalAction & {
  principal: ConnectionCaller['principal'];
  clientId: string;
  generation?: number;
  desktopApprovalOnly: boolean;
  signal: AbortSignal;
  /** Only the trusted approval adapter may attest to user verification. */
  answer(
    decision: Decision,
  ): 'accepted' | 'closed' | 'remote.desktop_confirm_only' | 'approval.forbidden_principal';
};
export interface TerminalRemoteInput {
  grantFor(deviceId: string, terminalId: string): { until: string } | null;
  listForTerminal(terminalId: string): NonNullable<TerminalView['remoteInput']>;
  endInputGrant(caller: ConnectionCaller, terminalId: string, deviceId?: string): number;
}
export interface TerminalRemote {
  /** Active, authorized devices only. Abort the stable lifetime on revocation or scope loss. */
  device(deviceId: string): { name: string; expiresAt: number; signal: AbortSignal } | undefined;
  /** How long the person has. The owner of the questions ends them by itself too. */
  approvalMs?(): number;
  request(call: TerminalRequest): void;
  bind(input: TerminalRemoteInput): () => void;
}
export interface TerminalHosts {
  /**
   * Connects the host for a person who wants a terminal there, and learns what it has. Rejects with
   * the reason why it does not come.
   */
  ready?(hostId: string, signal?: AbortSignal): Promise<void>;
  /**
   * The signal identifies one authenticated connection. Abort it when that connection ends. `shell`
   * is the login shell of its user.
   */
  connection(
    hostId: string,
  ): { tmux: boolean; signal: AbortSignal; shell?: string | undefined } | undefined;
  onConnected(recover: (hostId: string) => Promise<void>): () => void;
}
export interface TerminalDeps {
  hosts?: TerminalHosts;
  remote?: TerminalRemote;
  clock: Clock;
  ids: IdGenerator;
  db: Db;
  feed: ChangeFeed;
  settings: Pick<SettingsRepository, 'get'>;
  domainBus: DomainBus;
  bus: EventBus<KernelEvents>;
  blobs: Pick<Blobs, 'put' | 'resolve' | 'verify' | 'removeRef'>;
  redactor: SecretRedactor;
  env: Readonly<NodeJS.ProcessEnv>;
  home: string;
  excluded?: () => Promise<readonly number[]>;
  testEcho?: boolean;
  windowsShell?(): string;
  /**
   * `by` starts a program on a host: its log names them and the program gets the variables of the
   * host's settings. Koda's own commands there have nobody and get none (R4685).
   */
  workspace(hostId?: string, by?: Principal): Workspace;
  projects(): TerminalProjects;
  pty: PtyBridge;
}
