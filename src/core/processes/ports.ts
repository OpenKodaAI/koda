import type { Readable, Writable } from 'node:stream';
import type { ProcessOwner } from '@koda/contracts/entities/session';
import type { SandboxProfile } from '../sandbox';

/**
 * Ports of the processes module (L06 §2.6, L08 §5.10): every child the Core spawns. Frozen at
 * the M3 contract freeze as names and the methods below; P adds methods but does not rename or
 * remove what other packages consume.
 */

// ---------------------------------------------------------------------------------------------
// Offered

export interface SpawnRequest {
  owner: ProcessOwner;
  runId: string | null;
  stepId: string | null;
  command: string;
  args: readonly string[];
  cwd: string;
  /** Allow-listed environment only (secrets `ChildEnv`); never the Core's own env. */
  env: Readonly<Record<string, string>>;
  /** Names reviewed for this server only. Never extends an ordinary spawner's authority. */
  mcpEnvKeys?: readonly string[];
  /** Per-child keys from a verified runtime launch, never inherited across processes. */
  runtimeEnvKeys?: readonly string[];
  /** Names that a shell call, or the person for the shell of this machine, set (R4971). */
  shellEnvKeys?: readonly string[];
  sandboxed: boolean;
  /**
   * Required when `sandboxed` (P): what the sandbox confines the command to (L09 §5.10). The
   * spawner hands it to the `Confiner`; a sandboxed request without one is refused (fail closed).
   */
  profile?: SandboxProfile;
  /** `pipe` (default) gives the caller `stdin`; `ignore` closes it at once. */
  stdin?: 'pipe' | 'ignore';
}

export interface SpawnedProcess {
  processId: string;
  pid: number;
  /** Kills the whole process group (POSIX) or the process tree (Windows). */
  kill(signal?: 'SIGTERM' | 'SIGKILL'): void;
  readonly exited: Promise<{ exitCode: number | null; signal: string | null }>;
  /** P: the child's pipes (`null` when not piped). */
  readonly stdin: Writable | null;
  readonly stdout: Readable | null;
  readonly stderr: Readable | null;
  /**
   * P (L06 AC 9, L08 AC 11): SIGTERM to the whole group, then SIGKILL once `graceMs` (default
   * 3,000) has passed with any member still alive, grandchildren included. Resolves when no
   * member of the group is left; `escalated` tells whether SIGKILL was needed.
   */
  stop(graceMs?: number): Promise<{ escalated: boolean }>;
}

export interface ProcessSpawner {
  spawn(request: SpawnRequest): Promise<SpawnedProcess>;
}

/** One `processes` row a previous boot left open. */
export interface OpenProcessRow {
  id: string;
  pid: number;
  pgid: number | null;
  procStartTime: number | null;
}

/** A child in the table that the Core did not spawn itself. */
export interface AdoptedProcess {
  processId: string;
  /**
   * SIGTERM to the group, then SIGKILL after `graceMs` (default 3,000). Only the first call
   * signals, and only while the pid still is the process that was adopted.
   */
  stop(graceMs?: number): Promise<{ escalated: boolean }>;
  /** Closes the row. Afterwards `stop` signals nothing. */
  ended(exitCode: number | null): void;
}

/** V's boot reaping (L06 §6.1): the rows a previous boot left open. */
export interface ProcessRegistry {
  /**
   * M9: a child that a library of the Core started (the browser, L23 §5.1). It leads its own group
   * on POSIX. A child that is gone already gets a closed row.
   */
  adopt(input: {
    owner: ProcessOwner;
    pid: number;
    command: string;
    args: readonly string[];
  }): AdoptedProcess;
  liveFromOtherBoots(bootId: string): readonly OpenProcessRow[];
  markEnded(id: string, exitCode: number | null): void;
  /**
   * P (L06 §6.1 step 1, AC 19 reap half): for every row of another boot still open, signals the
   * group only when the pid is alive and its OS start time equals `proc_start_time` (SIGTERM,
   * then SIGKILL after `graceMs`, default 5,000), then closes the row (`exit_code` null).
   */
  reapOrphans(bootId: string, graceMs?: number): Promise<{ reaped: string[]; skipped: string[] }>;
}

/** A short diagnostic command (sandbox probe): no `processes` row, a minimal environment. */
export interface ProbeResult {
  exitCode: number | null;
  stdout: string;
  stderr: string;
  /** The binary could not be started at all (`ENOENT`, `EACCES`). */
  notFound: boolean;
  /** It did not end by itself in its time. */
  timedOut?: boolean;
}

export interface ProbeRunner {
  /**
   * An answer longer than `maxBytes` (default 64 KiB) counts as a failure. `enough`: what was said so
   * far is the answer, and a command that goes on waiting is ended.
   */
  run(
    command: string,
    args: readonly string[],
    timeoutMs: number,
    maxBytes?: number,
    enough?: (stdout: string) => boolean,
  ): Promise<ProbeResult>;
}

// ---------------------------------------------------------------------------------------------
// Consumed

/**
 * The sandbox (P's own `core/sandbox`, injected): turns a command into its confined form. A
 * refusal is a `KodaError` (`guardrail.denied`, reason `sandbox_unavailable`).
 */
export interface Confiner {
  confine(input: {
    command: string;
    args: readonly string[];
    cwd: string;
    env: Readonly<Record<string, string>>;
    profile: SandboxProfile;
  }): Promise<{
    command: string;
    args: string[];
    env: Record<string, string>;
    /** Releases what the wrap holds (mount points); called once the child has exited. */
    release(): void | Promise<void>;
  }>;
}

/** Secrets' child environment (L03 §5.5): whether a variable name may reach a child at all. */
export interface ChildEnvPolicy {
  isAllowedName(
    name: string,
    scope: Pick<SpawnRequest, 'owner' | 'runtimeEnvKeys' | 'shellEnvKeys'>,
  ): boolean;
}

/** OS facts about a pid (`m3-verify` per OS, docs/testing/verify-log.md). */
export interface ProcInfo {
  /** The OS-reported start time (Linux: clock ticks since boot; macOS: epoch seconds). */
  startTime(pid: number): number | null;
  /** Whether any member of the process group (POSIX) or the pid (Windows) is alive. */
  groupAlive(pgid: number): boolean;
  pidAlive(pid: number): boolean;
  /** Captured before a supervisor can exit. Re-check each identity after reparenting. */
  detachedChildren?(pgid: number): () => readonly number[];
}
