import type { RuntimeCapabilities, RuntimeEvent } from '@koda/contracts/entities/runtime';
import type { InstallKind } from '@koda/contracts/entities/runtime-access';
import type { PermissionMode } from '@koda/contracts/entities/common';
import type { Clock } from '../../kernel';
import type { Workspace } from '../../workspace';
import type {
  BridgeSpec,
  ExternalKind,
  ExternalOneShot,
  ExternalRuntime,
  ExternalStart,
  ExternalTurn,
} from '../ports';

export interface AdapterLaunch {
  argv: readonly string[];
  env: Readonly<Record<string, string>>;
  runtimeEnvKeys?: readonly string[];
  /** The process owns this registration from launch preparation until startup fails or it exits. */
  releaseChild?(): void;
  mediation: 'http-hook' | 'helper' | 'none' | 'handler' | 'acp';
  /** The verified helper and transport arguments. No bearer material. */
  helper?: { command: string; prefix?: readonly string[]; args: readonly string[] };
  sandboxed: boolean;
  oneShot: boolean;
  steer: boolean;
  /** Whether the CLI says what a turn used. Only one that never does has the cap of §5.9.3. */
  reportsUsage?: boolean;
  effort: boolean;
  /** How a session of a known ACP program starts so that it asks before it acts (L05 §5.7). */
  session?: {
    modes?: Readonly<{ [mode in PermissionMode]?: string | undefined }> | undefined;
    options: Readonly<Record<string, string>>;
    meta?: Readonly<Record<string, boolean>> | undefined;
  };
  /** Registry and consent revision. Changes require a fresh start. */
  revision: string;
  fullAccessAuthorized: boolean;
}

export interface PreparedBridge {
  /** Null where the CLI works without the bridge. */
  spec: BridgeSpec | null;
  launch: AdapterLaunch;
  /** Its own private folder and its own way to start, on a host (L05 §5.14.2). */
  scratch?: AdapterDeps['scratch'];
  spawn?: Workspace['spawn'];
  check?(): Promise<void>;
  close(): Promise<void>;
}

export interface AdapterRequest {
  pid: number;
  callId: string;
  tool: string;
  input: unknown;
}
type Callback<T> = (
  start: ExternalStart,
  turn: ExternalTurn,
  request: AdapterRequest,
  signal: AbortSignal,
) => Promise<T>;
export interface AdapterDeps {
  clock: Clock;
  uuid(): string;
  limits(): { maxProcesses: number; idleProcessMinutes: number; turnCapMinutes: number };
  capabilities(kind: ExternalKind, credentialId: string | null): Promise<RuntimeCapabilities>;
  /** Re-evaluate launch authority for this exact target, credential and mode on every dispatch. */
  launch(kind: ExternalKind, start: ExternalStart, spawn?: boolean): Promise<AdapterLaunch>;
  prepareBridge?(start: ExternalStart, launch: AdapterLaunch): Promise<PreparedBridge>;
  enterTurn?(
    start: ExternalStart,
    turn: ExternalTurn,
    pid: number,
    signal: AbortSignal,
  ): () => Promise<void>;
  oneShotStart(kind: ExternalKind, input: ExternalOneShot): Promise<ExternalStart>;
  /** Own private 0700 directories on the selected machine. */
  scratch(start: ExternalStart): Promise<{
    dir: string;
    check?(): Promise<void>;
    write?(name: string, bytes: Uint8Array): Promise<void>;
    close(): Promise<void>;
  }>;
  riskClasses(
    kind: ExternalKind,
    tool: string,
    input: unknown,
    start?: ExternalStart,
    turn?: ExternalTurn,
  ): string[];
  forwardCopilot?(
    start: ExternalStart,
    port: number,
  ): Promise<{ port: number; close(): Promise<void> }>;
  permission: Callback<boolean>;
  clientTool: Callback<unknown>;
  /** The turn stands still for an answer of the person. Its cap does not run then. */
  waiting?(turn: ExternalTurn): boolean;
  lifecycle(
    start: ExternalStart,
    event: { type: 'started' | 'exited'; pid: number; externalId: string | null },
  ): void;
  compacted?(
    start: ExternalStart,
    pid: number,
    event: Extract<RuntimeEvent, { type: 'compaction.completed' }>,
  ): void;
  established(start: ExternalStart, pid: number, externalId: string): Promise<void>;
  finished(
    start: ExternalStart,
    turn: ExternalTurn,
    callId: string,
    status?: 'ok' | 'error' | 'denied',
    message?: string,
  ): Promise<void>;
}

export interface ExternalRuntimes {
  select(installation: InstallKind): ExternalRuntime;
  get(kind: ExternalKind): ExternalRuntime;
  close(): Promise<void>;
}
