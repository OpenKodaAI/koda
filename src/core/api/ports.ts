import type { BridgeParams, BridgeResult, CoreToMainMethod } from '@koda/contracts/host-bridge';
import type { DeviceScope } from '@koda/contracts/procedure-meta';
import type { Principal } from '@koda/contracts/principal';
import type { ProcedurePath } from '@koda/contracts/rpc';

/**
 * Ports of the composed Core (M1 breakdown §2.5). The host ones are injected by the host
 * (`core/host`) or by tests (`api/testing.ts` fakes). The RPC guards are built by `compose` (P1);
 * `scopes`, `accessLoader` and `disk` keep their fail-closed or no-op defaults
 * (`port-defaults.ts`) until L24 (M10), the owning modules and P3 provide them.
 */

// ---------------------------------------------------------------------------------------------
// Host ports

/**
 * Core → main calls of the HostBridge (L01 §3.6): correlation ids and the per-method timeout
 * (`host-bridge.ts`); a headless Core rejects every call with `core.no_host`.
 */
export interface HostBridge {
  call<M extends CoreToMainMethod>(method: M, params: BridgeParams<M>): Promise<BridgeResult<M>>;
}

/**
 * Wraps the vault's data key with an OS secret store (L03 §5.1; `safeStorage` through the bridge on
 * the desktop). Keys and wraps are base64. Linux CI has no secure keyring, so tests inject
 * `testKeyWrapper` (ADR 0002 consequences).
 */
export interface KeyWrapper {
  backend(): Promise<{ backend: string; asyncAvailable: boolean }>;
  wrap(key: string): Promise<string>;
  /** Fails `vault.unreadable` when `wrapped` was not made by this wrapper. */
  unwrap(wrapped: string): Promise<string>;
}

/** `git config --global` values the profile is created from (L26 §5.3); `null` when unset. */
export interface GitConfig {
  globalUser(): Promise<{ name: string | null; email: string | null }>;
}

export interface OsUserInfo {
  /** The OS account name. */
  username: string;
  /** The account's full name; `null` when the platform lookup has none (L26 §5.3). */
  fullName: string | null;
  homeDir: string;
}

/** The OS account the Core runs as (L26 §5.3 profile, home-relative setting defaults). */
export interface OsUser {
  /** Trusted synchronous root for path policy before the profile has loaded. */
  readonly homeDir?: string;
  /** The account name, for `ssh` without a user of its own (L24b §5.2). */
  readonly username?: string;
  info(): Promise<OsUserInfo>;
}

/**
 * What only the host process can do to the Core as a process (L01 §4.1). Absent = headless
 * without a supervisor: `system.leaveSafeMode` then fails `core.no_host`.
 */
export interface CoreHost {
  /** Drain, exit and be started again normally by the supervisor (`safe-running` → `starting`). */
  restartNormally(): void;
}

/** Event-loop delay of the Core thread (L01 §8; `perf_hooks` in production). */
export interface EventLoopMonitor {
  lagMs(): number;
}

/** Resource use of the Core process (`system.v1.metrics`). */
export interface ProcessStats {
  rssBytes(): number;
  /** User + system CPU time since the process started, in microseconds. */
  cpuMicros(): number;
}

/**
 * L06 boot recovery (L01 §5.2 step 8). M3 provides it; until then nothing is recovered and
 * the Core only records the inputs (L01 §10.24).
 */
export interface BootRecovery {
  recover(args: {
    previousShutdown: 'clean' | 'running' | 'none';
    previousBootStable: boolean;
    bootId: string;
  }): void;
}

// ---------------------------------------------------------------------------------------------
// RPC guards (the interceptor's ports, L01 §5.9, §5.10)

/** Device scopes granted to a remote principal (L24 §5.6; host scopes L24b). */
export interface PrincipalScopes {
  scopesOf(principal: Principal): readonly DeviceScope[];
}

/** The `stored` row of an `accessFor` (L01 §3.2), from the owning module; `undefined` = none. */
export interface AccessLoader {
  load(path: ProcedurePath, input: unknown, principal: Principal): Promise<unknown>;
}

export interface IdempotencyArgs {
  key: string;
  principal: Principal;
  path: ProcedurePath;
  /** The parsed input (its `idempotencyKey` is ignored when hashing). */
  input: unknown;
}

/**
 * The idempotency store (L01 §5.10, R92). `lookup` returns a stored result, fails
 * `idempotency.conflict`, or returns `undefined`: the caller then runs the command and must call
 * `record` (it succeeded) or `release` (it failed); a concurrent call with the same key waits
 * until then. Never called for a `sensitive` procedure.
 */
export interface IdempotencyStore {
  lookup(args: IdempotencyArgs): Promise<{ result: unknown } | undefined>;
  /**
   * Runs the claimed command's handler: its first write transaction also writes the key's row
   * (L01 §5.10). Without a claim from `lookup`, just runs `fn`.
   */
  within<T>(args: { key: string; principal: Principal }, fn: () => Promise<T>): Promise<T>;
  record(args: IdempotencyArgs & { result: unknown }): void;
  release(args: { key: string; principal: Principal }): void;
}

/** The credit window of one stream (L01 §5.7); `streams.ts` `CreditWindow`. */
export interface StreamCredit {
  room(): { items: number; bytes: number };
  exhausted(): boolean;
  sent(position: number, bytes: number): void;
  ack(cursor: unknown): boolean;
  /** Installs the owner's cursor → position mapping for `ack` (default: a numeric cursor). */
  mapCursor(position: (cursor: unknown) => number | undefined): void;
  /** The highest position the client acknowledged; `undefined` before any `streams.ack`. */
  acked(): number | undefined;
  reset(): void;
  onAck(listener: () => void): () => void;
}

/** One open stream subscription. Its owner reads `credit` and ends when `signal` aborts. */
export interface StreamHandle {
  readonly streamId: string | null;
  readonly path: ProcedurePath;
  readonly signal: AbortSignal;
  readonly credit: StreamCredit;
  /** Ends the stream (its iterator sees `signal` abort). */
  abort(): void;
  /** Frees the slot and aborts `signal` with `reason`; idempotent. */
  release(reason?: Error): void;
}

/** Open streams per client and their credit (L01 §5.7). */
export interface StreamRegistry {
  /** Fails `rpc.rate_limited` past 256 open streams of one client. */
  open(args: {
    principal: Principal;
    clientId: string;
    path: ProcedurePath;
    streamId?: string;
  }): StreamHandle;
  /** `streams.ack`; `rpc.not_found` for a stream this client does not have open. */
  ack(clientId: string, streamId: string, cursor: unknown): void;
  /** `streams.cancel`; a stream that is not open is already cancelled. */
  cancel(clientId: string, streamId: string): void;
  /** The client's port or socket closed: every stream of it ends. */
  closeClient(clientId: string): void;
  /** Ends every stream; `core.shutting_down` makes streams send `end { reason: 'shutdown' }`. */
  closeAll(reason?: Error): void;
  count(): number;
}

/** Disk state for the `allowedAtCriticalDisk` gate (L02 §5.12); `full` reads as `low` here. */
export interface DiskGuard {
  state(): 'ok' | 'low' | 'critical';
}

/** Per-client rate limit (L01 §5.10). */
export interface RateLimiter {
  /** `null` when the call may run, else the wait before retrying, in ms. */
  take(principal: Principal, clientId: string): number | null;
}

/**
 * The calls of paired devices (L24 §3.4, §5.9): the lock of a device that waited too long, and the
 * question to the person before a `remote-with-approval` call runs. Other principals pass.
 */
export interface DeviceCallGuard {
  checkOpen(principal: Principal, path: string): void;
  accepted(principal: Principal, path: string): void;
  /** The service behind this path raises the question by itself (L20 §5.13.2). */
  askedByOwner(path: string): boolean;
  /** Comes back after a yes, and only then. */
  ask(call: {
    principal: Principal;
    path: string;
    input: unknown;
    inputText: string;
    sensitive: boolean;
    signal: AbortSignal | undefined;
  }): Promise<void>;
}

/** Undefined: nobody of the room may call it. */
export interface RoomAccess {
  device(path: string): DeviceScope | undefined;
  pairing(path: string): boolean;
}

export interface RpcGuards {
  /** Absent: no device can ask, and every `remote-with-approval` call is refused. */
  devices?: DeviceCallGuard;
  scopes: PrincipalScopes;
  /** On a host: the only procedures that its room has (L24b §5.18.1). */
  room?: RoomAccess;
  accessLoader: AccessLoader;
  idempotency: IdempotencyStore;
  streams: StreamRegistry;
  disk: DiskGuard;
  rateLimit: RateLimiter;
  /** Hears how long a query or a command took that waited for nobody (L27 §2). */
  timed?: (procedure: string, ms: number) => void;
  /** A call met a damaged page of the database (L02 §5.9). */
  damaged?: () => void;
}
