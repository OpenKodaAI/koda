import type { ID, ISODate } from './common';
import type { Host } from './code';

/** What the interface shows of a remote host (L24b §3, §9). Zod-free. */

export const HOST_MODES = ['agentless', 'remote-core'] as const;
export type HostMode = (typeof HOST_MODES)[number];

/** L24b §4.1. This computer has no link, so its row carries no state. */
export const HOST_LINK_STATES = [
  'idle',
  'connecting',
  'verifying',
  'awaiting_trust',
  'authenticating',
  'online',
  'backoff',
  'blocked',
  'failed',
  'needs_user',
] as const;
export type HostLinkState = (typeof HOST_LINK_STATES)[number];

/** L24b §4.3. */
export const HOST_CORE_STATES = [
  'none',
  'installing',
  'install_failed',
  'installed',
  'update_pending',
  'incompatible',
  'newer_on_host',
] as const;
export type HostCoreState = (typeof HOST_CORE_STATES)[number];

export const HOST_AUTH_KINDS = ['agent', 'key', 'password'] as const;
export type HostAuthKind = (typeof HOST_AUTH_KINDS)[number];
export const HOST_TRANSPORTS = ['ssh2', 'system-ssh'] as const;
export type HostTransport = (typeof HOST_TRANSPORTS)[number];
export const BOOT_SERVICE_STATES = ['none', 'requested', 'installed', 'failed'] as const;
export type BootServiceState = (typeof BOOT_SERVICE_STATES)[number];
export const MANAGED_RUNTIMES = ['node', 'uv'] as const;
export type ManagedRuntime = (typeof MANAGED_RUNTIMES)[number];

export interface OfferedRuntime {
  kind: ManagedRuntime;
  version: string;
  url: string;
  bytes: number;
  /** Its folder on the host. */
  directory: string;
}

/** Why no sandbox, or `null` when there is one (L24b §5.7, §5.8). */
export interface HostSandbox {
  mechanism: 'bwrap' | 'seatbelt' | null;
  /** The egress relay can be built, so allowed hosts can be reached from inside. */
  relay: boolean;
  reasonKey?: string;
}

export interface HostMetrics {
  cpuPct: number | null;
  memUsedBytes: number | null;
  memTotalBytes: number | null;
  diskFreeBytes: number | null;
  diskTotalBytes: number | null;
  load1: number | null;
  at: ISODate;
}

/** One host of `hosts.list`. `Host` with what the Hosts section shows (R18). */
export interface HostView extends Host {
  kind: 'local' | 'ssh';
  mode?: HostMode;
  linkState?: HostLinkState;
  /** The jump host that stands in the way. Its own row says why. */
  via?: ID;
  lastSeenAt?: ISODate;
  error?: { key: string };
  metrics?: HostMetrics;
  coreVersion?: string;
  coreState?: HostCoreState;
  activeRuns?: number;
  sandbox?: HostSandbox;
  cleanupPending?: boolean;
  /** The kill switch of the host itself is on (L24b §5.26). Absent while it is not known to be. */
  killSwitchOn?: boolean;
  platform?: 'posix' | 'windows';
  autonomy?: { enabled: boolean; bootService: BootServiceState; installs: number };
  /** A jump host made from `~/.ssh/config`. It is shown under its parent. */
  hidden?: boolean;
  archivedAt?: ISODate;
}

/** The Windows differences the host card lists (L24b §5.30). */
export interface HostWindowsCaps {
  driver: 'winsup' | 'powershell';
  detach: 'wmi' | 'breakaway' | 'scheduled-task' | 'none';
  treeKill: 'job' | 'taskkill';
  atomicWrite: 'write-through' | 'replace';
  durableTerminals: boolean;
  gitCredential: 'helper' | 'env';
  cliHelper: boolean;
  crashDumpGuard: boolean;
}

export interface HostCapabilities {
  platform: 'posix' | 'windows';
  os: string;
  /** The product version of macOS. */
  osVersion?: string;
  arch: string;
  shell: string;
  /** The folders of the user as full paths. The last two only where the user moved them. */
  folders?: { home: string; config?: string; data?: string };
  glibc?: string;
  git?: string;
  tmux: boolean;
  rg: boolean;
  docker: boolean;
  watch: 'native' | 'polling';
  sandbox: HostSandbox;
  forwards: { remoteTcp: boolean; streamLocal: boolean };
  display: {
    kind: 'aqua' | 'win-interactive' | 'x11' | 'wayland' | null;
    permissions: { screen: string; accessibility: string } | null;
  };
  node?: string;
  /** Only on a host that no bundle is built for: what the `portable` one needs of it (§5.29). */
  portable?: { node: boolean; script: boolean };
  uv?: string;
  agentClis: { name: string; version: string | null; path: string }[];
  forgeClis: { name: string; version: string | null }[];
  windows?: HostWindowsCaps;
  posix?: { supervisor: 'hook' | 'sh' };
  cpus: number | null;
  memTotalBytes: number | null;
  probedAt: ISODate;
}

export interface HostEnvEntry {
  key: string;
  /** Absent when the value is a secret. The interface never sees that value. */
  value?: string;
  secret?: boolean;
}

/** Answered once with `secrets.submitRequested`. The words are those of the server. */
export interface HostPrompt {
  formId: ID;
  /** The host that asks: this one, or a jump host in front of it. */
  hostId: ID;
  instructions: string;
  fields: { name: string; label: string; echo: boolean }[];
  expiresAt: ISODate;
}

/** `changed`: another key was trusted here. `revoked`: the user's file forbids this one. */
export const HOST_KEY_VERDICTS = ['match', 'unknown', 'changed', 'revoked'] as const;
/** `import`: it came with an archive, and nobody confirmed it on this computer (L24b §5.3 rule 7). */
export const HOST_KEY_SOURCES = ['koda', 'import', 'known_hosts'] as const;
export interface HostKeyCheck {
  verdict: (typeof HOST_KEY_VERDICTS)[number];
  /** The key that the shown one was compared with. Absent when nobody knows one. */
  against?: {
    alg: string;
    sha256: string;
    from: (typeof HOST_KEY_SOURCES)[number];
    /** Where the line is. Only for `known_hosts`. */
    file?: string;
    line?: number;
  };
}

export interface HostDetailView extends HostView {
  port: number;
  username?: string;
  auth: HostAuthKind;
  keyPath?: string;
  /** A passphrase or a password is stored. */
  secretStored: boolean;
  jumpHostId?: ID;
  /** The hosts on the way, from this computer on, hidden ones too. Absent for a direct host. */
  jumpHostIds?: ID[];
  transport: HostTransport;
  sshConfigAlias?: string;
  /** The command that needs a yes before Koda runs it, expanded for this host. */
  proxyCommand?: { command: string; sha256: string; confirmed: boolean };
  hostKey?: { alg: string; sha256: string; confirmedAt?: ISODate };
  /** The key that the server showed last. Only this one can be trusted (L24b §5.3 rule 6). */
  shownKey?: { alg: string; sha256: string };
  /** What the rules of L24b §5.3 say of `shownKey`. Absent while the host showed none. */
  keyCheck?: HostKeyCheck;
  /** What the server asks the person who connects. Only the window that connects sees it. */
  prompt?: HostPrompt;
  defaultDir?: string;
  concurrency: number;
  env: HostEnvEntry[];
  agentForwarding: boolean;
  keepConnected: boolean;
  capabilities?: HostCapabilities;
  managedRuntimes: { kind: ManagedRuntime; version: string; consentedAt: ISODate }[];
  /** What Koda would bring there after a yes: the consent names it (L24b §5.34). */
  offeredRuntimes: OfferedRuntime[];
  webhookBase?: string;
  /** Days. `null` = until the user changes it. */
  maxOfflineDays: number | null;
  /** Days. `null` = never. */
  orphanDays: number | null;
  /** The part of each budget that the host may spend by itself, in percent. */
  envelopePct: number;
  devicePath: boolean;
  createdAt: ISODate;
  updatedAt: ISODate;
}

export const HOST_TEST_STEPS = [
  'resolve',
  'proxy',
  'tcp',
  'jump',
  'hostkey',
  'auth',
  'platform',
  'shell',
  'probe',
  'core',
] as const;
export type HostTestStepId = (typeof HOST_TEST_STEPS)[number];
export interface HostTestStep {
  id: HostTestStepId;
  ok: boolean;
  ms: number;
  errorCode?: string;
  detail?: { key: string; params?: Record<string, string | number> };
}

export interface ForwardView {
  id: ID;
  hostId: ID;
  remoteHost: string;
  remotePort: number;
  localPort: number;
  localUrl: string;
  label?: string;
  state: 'open' | 'closed' | 'error';
  createdAt: ISODate;
}

/** What still runs or stays on a host that Koda could not clean (L24b §5.23). No value is in it. */
/** Where the removal of Koda from a host can stop (L24b §5.23). */
export const HOST_CLEANUP_STEPS = ['inspect', 'boot', 'stop', 'remove'] as const;
export type HostCleanupStep = (typeof HOST_CLEANUP_STEPS)[number];

export interface HostOwedView {
  hostId: ID;
  name: string;
  reachable: boolean;
  lastSeenAt: ISODate | null;
  /** Runs, spend and events of the host after this are not known here. */
  lastSyncAt: ISODate | null;
  /** `since`: when the host was to end it. Absent while nobody asked it to. */
  uninstalls: { automationId: ID; name: string; since?: ISODate }[];
  vaultRefs: { ref: string; kind: string; vendor?: string; rotateUrl?: string }[];
  oauthGrants: {
    grantId: ID;
    vendor: string;
    accountLabel: string;
    status: 'push_owed' | 'active' | 'needs_reauthorize' | 'revoke_owed';
    revocable: 'endpoint' | 'manual';
    manualUrl?: string;
  }[];
  cleanupPending: boolean;
  /** Why the last try to remove Koda there stopped. Absent while nobody tried on a link. */
  cleanupError?: { code: string; step?: HostCleanupStep; reason?: string };
  /** The host may start Koda by a command of an administrator. This one takes it back. */
  adminUndo?: string;
  stopsOwed: number;
  pausesOwed: number;
  controlsOwed: number;
}

/** L24b §4.8. */
export const HOST_INSTALL_STATES = [
  'installing',
  'installed',
  'uninstall_owed',
  'desktop',
] as const;
export type HostInstallState = (typeof HOST_INSTALL_STATES)[number];

export interface HostAutonomyInstall {
  installId: string;
  automationId: ID;
  name: string;
  state: HostInstallState;
  desired: 'installed' | 'paused' | 'removed';
  desiredReason?: string;
  revWanted: number;
  revInstalled: number | null;
  observed?: { state: string; pausedReason?: string; nextRunAt?: ISODate; at: ISODate };
  uninstallOwed: boolean;
  leaseUntil: ISODate | null;
}

export interface HostAutonomyStatus {
  enabled: boolean;
  bootService: BootServiceState;
  /**
   * What the boot service writes there, byte for byte (L24b §5.33.5). Absent while nobody knows the
   * folders of the host, and always for a paired device.
   */
  boot?: {
    files: { path: string; text: string }[];
    commands: string[];
    /** Null: the host did not say yet. */
    startsAt: 'boot' | 'login' | null;
    /** What an administrator runs so that it starts with the host. */
    adminCommand: string | null;
    failedStep: string | null;
  };
  installs: HostAutonomyInstall[];
  vaultRefs: number;
  /** What the host may spend by itself. `null` until autonomy was on once. */
  envelope: {
    workspaceMonthMicroUsd: number | null;
    agentDay: { agentId: ID; microUsd: number }[];
    exhausted: boolean;
  } | null;
  /** The most that this host can get: the shares of all hosts are 100 % together. */
  shareLeftPct?: number | undefined;
  lastSyncAt: ISODate | null;
  /** The host waits for an update and starts nothing. */
  quiesced: boolean;
  /**
   * The room at the relay where paired devices answer this host (§5.18.1). Null while the switch is
   * off or the host has made no keys yet.
   */
  room: {
    /** What the owner of the relay starts it with. */
    id: string;
    /**
     * The host joined the relay, as far as this computer knows. False while the host is not linked,
     * because then nobody can say so.
     */
    attached: boolean;
  } | null;
}

/** A row of Settings, Hosts, Runtimes: `runtimes.list { hostId }` (L05) as the interface shows it. */
export interface HostRuntimeView {
  hostId: ID;
  kind: string;
  installed: boolean;
  version: string | null;
  signedIn: boolean;
}
