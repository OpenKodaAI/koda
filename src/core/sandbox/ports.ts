import type { SandboxStatus } from '@koda/contracts/entities/guardrails';
import type { Principal } from '@koda/contracts/principal';
import type { WriteTx } from '../db';

/**
 * Ports of the sandbox module (L09 §5.10). Frozen at the M3 contract freeze as names and the
 * methods below; P adds methods but does not rename or remove what other packages consume.
 */

// ---------------------------------------------------------------------------------------------
// Offered

export interface SandboxProfile {
  readRoots: readonly string[];
  writeRoots: readonly string[];
  /** Loopback port of the egress proxy listener for this command. */
  proxyPort: number | null;
  /** P: the listener's credentialled URL (`EgressListener.proxyUrl`); never logged. */
  proxyUrl?: string | null;
  /** P: the run temp dir (L02 §5.1): readable, writable, the child `TMPDIR`. */
  runTempDir?: string | null;
  /** P: the per-worktree overlay cache dir (`<run temp root>/cache/<wtr>`), writable. */
  cacheDir?: string | null;
  /** P: the realpaths of the gitdirs inside the write roots (their internals stay protected). */
  gitDirs?: readonly string[];
  /** The durable post-command inventory and the command's network provenance (§5.10, §5.15). */
  runId?: string;
  stepId?: string | null;
  onExit?: () => Promise<void>;
  /** P: `guardrails.sandboxReadExtra` and `guardrails.denylistExtra` (absolute paths). */
  readExtra?: readonly string[];
  denyExtra?: readonly string[];
}

/** Why the sandbox cannot start on this target (§5.10 fail closed). */
export type SandboxReason =
  | 'bwrap_missing'
  | 'socat_missing'
  | 'rg_missing'
  | 'userns_restricted'
  | 'helper_failed'
  | 'seatbelt_failed';

export interface Sandbox {
  status(): SandboxStatus;
  /**
   * Wraps a command so it runs confined; `null` when the sandbox is unavailable (fail closed).
   *
   * P: the library's wrap is asynchronous (it scans the profile's paths), so the synchronous
   * form cannot confine: it returns `null` (fail closed) on every target. Use `confine`, or
   * `ProcessSpawner.spawn({ sandboxed: true, profile })`, which calls it.
   */
  wrap(
    command: string,
    args: readonly string[],
    profile: SandboxProfile,
  ): { command: string; args: string[] } | null;
  /** P: the reason behind `unavailable`, `null` otherwise. */
  reason(): SandboxReason | null;
  /** P: the message key shown with the status (`guardrails.sandbox.*`), `null` when active. */
  reasonKey(): string | null;
  /** P: probes the OS once (or again) and returns the new status. */
  probe(): Promise<SandboxStatus>;
  /** Resolves when no probe is on its way. A run waits for it before it is told what it may do. */
  answered(): Promise<void>;
}

// ---------------------------------------------------------------------------------------------
// Offered: the per-target switch (L09 §2.4 `unsandboxed_targets`, §5.10)

/** `local` or a host's `hst_` id. */
export type TargetKey = string;

export interface UnsandboxedTarget {
  target: TargetKey;
  allowUnsandboxed: boolean;
  acknowledged: boolean;
}

/** What an `execute` on a target may do (§5.10, step 9). */
export type ExecuteAdmission =
  | { kind: 'sandboxed' }
  | { kind: 'unsandboxed' }
  | { kind: 'denied'; reason: 'sandbox_unavailable'; reasonKey: string | null };

export interface UnsandboxedTargets {
  get(target: TargetKey): UnsandboxedTarget;
  /** `guardrails.setAllowUnsandboxed` (§3.2): ack rules, local-only widening, covered write. */
  set(
    input: { value: boolean; acknowledge?: boolean; hostId?: string },
    principal: Principal,
  ): Promise<UnsandboxedTarget>;
  /** `auto-edit` while the target has no active sandbox and is not acknowledged, else `null`. */
  modeCap(target: TargetKey): 'auto-edit' | null;
  admitExecute(target: TargetKey): ExecuteAdmission;
  /** The `sandbox` rows of `guardrails.state` (§3.1): `local` first, then stored host targets. */
  rows(): SandboxTargetRow[];
}

/** One row of `GuardrailsState.sandbox`. */
export interface SandboxTargetRow {
  target: TargetKey;
  status: SandboxStatus;
  reasonKey: string | null;
  allowUnsandboxed: boolean;
  acknowledged: boolean;
}

// ---------------------------------------------------------------------------------------------
// Consumed

/** One change of a covered row (L03 §5.14), as M's `prepareCovered` takes it. */
export interface CoveredRowChange {
  table: 'unsandboxed_targets';
  key: string;
  op: 'insert' | 'update' | 'delete';
  values: Record<string, unknown>;
}

/**
 * M (row MAC, L03 §5.14, L09 §5.19): writes to `COVERED_ROWS`. `widen` signs the row through
 * `prepareCovered` + `rowMac` and fails `vault.locked` while the vault is not unlocked; `narrow`
 * always applies at once (an overlay `guardrail_narrowings` row while locked, AC 71).
 */
export interface CoveredWriter {
  widen(change: CoveredRowChange, apply: (tx: WriteTx) => void): Promise<void>;
  narrow(change: CoveredRowChange, apply: (tx: WriteTx) => void): Promise<void>;
}

/**
 * The targets other than `local` (L24b §5.7). A host without a mechanism is `unsandboxed`: it needs
 * no switch, and every command there says so. `unavailable` is one whose mechanism does not start.
 */
export interface HostSandboxStatus {
  /** `null` = unknown host. */
  status(hostId: string): SandboxStatus | null;
  /** Why there is no sandbox, `null` where there is one. */
  reasonKey(hostId: string): string | null;
  /** The hosts of the user, in the order of their names. */
  ids(): readonly string[];
}

/** The sandbox-runtime library behind an adapter (only `srt-adapter.ts` imports it). */
export interface SandboxBackend {
  /**
   * Starts the library once with the egress proxy's loopback port; idempotent. On Linux the
   * library needs ripgrep for its deny-path scan: `ripgrepCommand` is the binary the probe
   * checked (`null`: the library's default, `rg` on PATH), and `bwrap` the bubblewrap
   * (`null`: the one on PATH).
   */
  initialize(
    proxyPort: number,
    ripgrepCommand?: string | null,
    bwrap?: string | null,
  ): Promise<void>;
  /** Wraps a shell command line; resolves to the line to run with `bash -c`. */
  wrap(input: { commandLine: string; cwd: string; config: SandboxFsConfig }): Promise<string>;
  /** Frees what one wrap held (bubblewrap mount points). */
  release(): void;
  reset(): Promise<void>;
  /**
   * Linux: the library's seccomp helper, which runs every confined command in a nested user
   * namespace of its own (`null`: none for this architecture). The probe runs it (§5.10).
   */
  seccompHelper?(): Promise<string | null>;
}

/** The filesystem part of a profile, as the library takes it (§5.10). */
export interface SandboxFsConfig {
  denyRead: string[];
  allowRead: string[];
  allowWrite: string[];
  denyWrite: string[];
}
