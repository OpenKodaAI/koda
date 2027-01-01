import type { HostAuthorization } from '../../integrations';
import type { PtyBridge } from '../../terminals';
import type {
  ServiceCall,
  Activity,
  BootPhaseSchema,
  MainToCoreMessage,
} from '@koda/contracts/host-bridge';
import type { WipeStepResult } from '@koda/contracts/entities/storage';
import type { Principal } from '@koda/contracts/principal';
import type { Hello, SystemInfo } from '@koda/contracts/rpc';
import type { WebSocket } from 'ws';
import type * as z from 'zod';
import type { FaultPoints } from '../../kernel/faults';
import type {
  Clock,
  CoreConfig,
  DomainBus,
  EventBus,
  IdGenerator,
  KernelEvents,
  Logger,
  dataDirLayout,
} from '../../kernel';
import type {
  ChangeFeed,
  ReaderPool,
  DataDirLock,
  Db,
  EventStore,
  KernelMeta,
  Migration,
  SettingsRepository,
} from '../../db';
import type { createDesktopHost, DesktopPlatform } from '../../computer';
import type { McpAuthorizationDeps } from '../../mcp';
import type {
  HostResolver,
  ProxyConfig,
  TestModelFactory,
  OAuthTransport,
  SocketTransport,
  OAuthListener,
} from '../../provider-net';
import type { ConnectTls, RemoteDeps } from '../../remote';
import type { SecretRedactor } from '../../secrets';
import type { EgressDialer } from '../../egress-proxy';
import type { RunTemp, StorageDeps } from '../../storage';
import type { Lifecycle } from '../lifecycle';
import type {
  BootRecovery,
  CoreHost,
  EventLoopMonitor,
  GitConfig,
  HostBridge,
  KeyWrapper,
  OsUser,
  ProcessStats,
  RpcGuards,
  StreamRegistry,
} from '../ports';
import type { KodaRouter, ModuleFacades } from '../router';
import type { PerfProbe } from '../../diagnostics';
import type { HostsOwner } from './m7-hosts';

/** L01 §5.2 step 12: a boot that ran this long without a crash is stable. */
export const BOOT_STABLE_AFTER_MS = 60_000;

export type BootProgress = {
  phase: z.infer<typeof BootPhaseSchema>;
  step: number;
  of: number;
};

/** Ports the host injects (L00 §3): everything with side effects outside the data dir. */
export interface CorePorts {
  testCodeHome?: string;
  pty?: PtyBridge;
  /** The computer driver of main (L23 §5.4). Absent = no screen. */
  desktop?: ReturnType<typeof createDesktopHost>;
  /** Only a dedicated host may opt into background searches and external runtime execution. */
  runtimeHost?: {
    discovery: 'system' | 'path';
    env: Readonly<Record<string, string>>;
    helper?(): { command: string; args: readonly string[] } | undefined;
  };
  clock: Clock;
  ids: IdGenerator;
  logger: Logger;
  runtime: { platform: string; node: string; electron?: string; arch?: string };
  freeDiskBytes?: (dir: string) => number | undefined;
  /** Defaults to the migrations embedded in this binary. */
  migrations?: readonly Migration[];
  /** Core → main calls (L01 §3.6). Absent = headless: `noHostBridge` (`core.no_host`). */
  hostBridge?: HostBridge;
  /** Vault data-key wrap (L03 §5.1). Absent = the bridge-backed one, or none headless. */
  keyWrapper?: KeyWrapper;
  /** Profile creation (L26 §5.3). Absent = the `git` reader. */
  gitConfig?: GitConfig;
  osUser: OsUser;
  /** The supervisor side of the process (`system.leaveSafeMode`). Absent = headless. */
  host?: CoreHost;
  /** `boot.progress` to main (L01 §3.6, §5.2 step 5). Absent = nobody is waiting. */
  bootProgress?: (progress: BootProgress) => void;
  /** Event-loop delay of the Core thread (`system.health`, `system.v1.metrics`, `pong`). */
  eventLoop?: EventLoopMonitor;
  /** What the process measures of itself (L27 §2). Absent: no sample is taken and nothing is timed. */
  perf?: PerfProbe;
  /** Defaults to this process's memory and CPU use. */
  processStats?: ProcessStats;
  /**
   * The vault's redactor (L03 §5.6), when the host already hooked it into `logger` (its own lines
   * before and outside the Core are then masked too). Absent: `compose` creates one and wraps
   * `logger` with it, so every line the Core writes passes through it either way.
   */
  redactor?: SecretRedactor;
  /**
   * The folder holding the bundled `catalogue.json.gz`, `models.overrides.json` and `plans.json`
   * (L04 §5.3, electron-builder `extraResources`). Absent: the packaged app's
   * `process.resourcesPath/resources`, else the nearest `resources/` above the Core bundle.
   */
  resourcesDir?: string;
  /** How provider-net reaches vendors (L04 §7). Absent: no proxy, system DNS, no test hooks. */
  network?: CoreNetwork;
  /**
   * Linux: the X authority file of the desktop session (R4499). The host takes it out of its own
   * environment, so that only the headed browser gets it.
   */
  xAuthority?: string;
  /**
   * What the programs of this user were started with, as far as it names a screen. The Core of a
   * host finds the screen of its user with it (L23 §5.11). Absent: it has none.
   */
  environments?: () => Iterable<Readonly<Record<string, string | undefined>>>;
  /** `koda-disclaim` of a host with macOS: every child starts through it (L23 §5.11). */
  disclaim?: string;
  /** `koda-winsup` on Windows: every child is in a Job Object that ends with the Core (L01 §5.11). */
  winsup?: string;
  /** A test host reads crash points once, before child environments are prepared. */
  faults?: FaultPoints;
  /**
   * Test builds only (L28 §5.6, package N): the host's fake model behind `test.fakeModel.*`. The
   * Core never builds one itself (L28 AC 12); without it the procedures stay stubs.
   */
  fakeModel?: FakeModelHost;
}

/** What a test host offers for `test.fakeModel.load` / `calls` (the model is `testModels`'). */
export interface FakeModelHost {
  /** Installs a script for the connection's fake model; throws `rpc.invalid_input` if refused. */
  load(connectionId: string, script: unknown): { turns: number };
  calls(connectionId: string): Record<string, unknown>[];
}

/** The network the host gives provider-net (`compose/provider-net.ts`). */
export interface CoreNetwork {
  /** `HTTPS_PROXY` / `NO_PROXY` of the Core's environment (R100). */
  proxy?: ProxyConfig;
  /** DNS (tests). Absent: the system resolver. */
  resolver?: HostResolver;
  /**
   * `KODA_TEST_PROVIDER_BASE` (L28 §5.3): every brand, models.dev and the discovery probes point
   * at this loopback fake server. Honoured only when `__KODA_TEST_HOOKS__` is true.
   */
  testProviderBase?: string;
  /** Certificate of the local preview fixture, accepted only by test builds. */
  testPreviewCa?: string;
  /** Test builds only: the `fake` brand's model (`FakeLanguageModel`, L28 §5.2). */
  testModels?: TestModelFactory;
}

/**
 * What tests inject: module facades replacing the composed ones, RPC guards replacing the real
 * ones, L06's boot recovery (M3), and storage ports of later milestones or crash injection.
 */
export interface CoreOverrides {
  /** In-process connection fixtures only. Never read from RPC, flags or the environment. */
  connections?: {
    transport?: OAuthTransport;
    /** The transport answers for the package registries too. */
    registries?: boolean;
    /** The package managers that a Core of the test finds are its own too, and ask nobody. */
    installers?: boolean;
    sockets?: SocketTransport;
    listen?: OAuthListener;
    openExternal?: McpAuthorizationDeps['openExternal'];
    testCimdUrl?: string;
    /** Asks a vendor for a grant that is a host's own (L16 §5.11). */
    hostAuthorization?: HostAuthorization;
  };
  facades?: Partial<ModuleFacades>;
  /** The owner of hosts (L24b). M10 composes the real one; until then a test brings its own. */
  hosts?: HostsOwner;
  guards?: Partial<RpcGuards>;
  /** What remote access takes from this computer (L24): a test keeps every socket on it. */
  remote?: Partial<
    Pick<RemoteDeps, 'hostname' | 'shell' | 'tailnet' | 'relay' | 'bindTo' | 'aliveMs'>
  > & {
    /** The way to a relay, for a test whose relay is on this computer. */
    relayConnect?: ConnectTls;
  };
  recovery?: BootRecovery;
  /** What a Core of a host says about its version, for a test with two versions (L24b §5.22). */
  speaks?: { coreVersion?: string; contractVersion?: string; schemaVersion?: string };
  /** Main's half of desktop use (L23 §5.4), for tests. */
  desktop?: DesktopPlatform;
  /** Where the egress proxy finds an allowed name, for a test that stays on this computer. */
  egressDialer?: EgressDialer;
  storage?: Partial<
    Pick<
      StorageDeps,
      'paths' | 'secrets' | 'participants' | 'sanitizers' | 'projections' | 'restart' | 'fault'
    > & { osTmpDir: string }
  >;
}

/** Facts about this boot (L01 §2, §5.2 step 6). */
export interface BootFacts {
  /** `boot.count` after this boot incremented it, as a decimal string (L06 stamps runs with it). */
  bootId: string;
  previousShutdown: 'clean' | 'running' | 'none';
  previousBootStable: boolean;
  /** Set on the first start of another version of Koda (L29 §3 `app.started`). */
  previousVersion?: string;
  /** When `openCore` started, on the Core clock. */
  startedAt: number;
}

export interface Core {
  readonly config: CoreConfig;
  /** The writer connection (module blocks and tests; RPC clients never see it). */
  readonly db: Db;
  readonly router: KodaRouter;
  readonly bus: EventBus<KernelEvents>;
  readonly feed: ChangeFeed;
  readonly settings: SettingsRepository;
  readonly ports: CorePorts;
  readonly guards: RpcGuards;
  readonly lifecycle: Lifecycle;
  readonly streams: StreamRegistry;
  readonly boot: BootFacts;
  /** The end of the link with its desktop. Only the Core of a host has one (L24b §5.14). */
  readonly hostSide: HostSide | undefined;
  info(): SystemInfo;
  hello(principal: Principal): Hello;
  activity(): Activity;
  /**
   * Main → Core `shortcut.fired` / `tray.action` (L01 §3.6, L09 §5.16): handed to the module that
   * owns them (the kill switch). Returns false when no module took the message.
   */
  hostMessage(message: MainToCoreMessage): boolean;
  /** An error that ends this process (L29 §5.9.2): its report, and a line in the log. */
  crashed(error: unknown): void;
  /**
   * Main → Core calls other than `ping` (L01 §3.6): `media.fetchImage` for `koda-img` (L03
   * §5.8). Resolves to the call's result; rejects with a `KodaError`.
   */
  hostCall(method: ServiceCall, params: unknown): Promise<unknown>;
  /** `ready` was sent (L01 §5.2 step 11): starts the step-12 stability timer. */
  markReady(): void;
  /**
   * Stores `client.connected` / `client.disconnected` (L01 §3.5), audited for remote principals.
   * Never throws: a Core that is closing or cannot write logs it and goes on.
   */
  recordClient(change: 'connected' | 'disconnected', client: ClientInfo): void;
  /**
   * The drain of L01 §5.5 (`draining`): refuse new commands, end every stream, wait for work to
   * checkpoint (none exists before M3) within `deadlineMs - 3 000`, then `close()`.
   */
  drain(reason: CoreStopReason, deadlineMs: number): Promise<void>;
  /** Clean shutdown (L01 §4.2 `closing`): marks a clean stop, checkpoints, closes, unlocks. */
  close(): void;
}

/** A client of a channel (L01 §3.1, §3.5). */
export interface ClientInfo {
  clientId: string;
  principal: Principal;
  /** The channel it came in on. */
  kind: 'desktop' | 'remote' | 'host-link' | 'dev-attach' | 'bridge';
}

/** What the listener of a host Core needs from it. */
export interface HostSide {
  accept(ws: WebSocket): Promise<void>;
  /** The Core has to end: nobody needed it for long, or its desktop asked. */
  onExit(listener: (drain: boolean) => void): void;
}

export type CoreStopReason =
  'quit' | 'update' | 'restart' | 'os-shutdown' | 'signal' | 'parent-closed' | 'close';

/** What `openCore` hands `compose` once the database is open and migrated. */
export interface Opened {
  appVersion: string;
  layout: ReturnType<typeof dataDirLayout>;
  lock: DataDirLock;
  db: Db;
  schemaHead: string | null;
  startedAt: number;
  wiped: WipeStepResult[] | undefined;
}

/** The kernel services every module builder receives (`compose/kernel.ts`). */
export interface Kernel {
  config: CoreConfig;
  ports: CorePorts;
  overrides: CoreOverrides;
  opened: Opened;
  clock: Clock;
  ids: IdGenerator;
  logger: Logger;
  db: Db;
  /** Read-only queries on their own threads (L02 §5.3). A module lists its reads in `reads.ts`. */
  readers: ReaderPool;
  bus: EventBus<KernelEvents>;
  /** Bus-only domain events of the catalogue (M2 breakdown §2.3); producers emit after commit. */
  domainBus: DomainBus;
  meta: KernelMeta;
  events: EventStore;
  feed: ChangeFeed;
  settings: SettingsRepository;
  /** Where runs write what they need for a while: outside of the data directory (L02 §5.1). */
  runTemp: RunTemp;
  facts: BootFacts;
}
