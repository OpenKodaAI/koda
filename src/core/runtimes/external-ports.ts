import type { EffortLevel, PermissionMode } from '@koda/contracts/entities/common';
import type {
  InterruptReason,
  RuntimeCapabilities,
  RuntimeEvent,
  RuntimeKind,
} from '@koda/contracts/entities/runtime';
import type { InstallKind } from '@koda/contracts/entities/runtime-access';
import type { UsageCounts } from '@koda/contracts/entities/usage';
import type { Workspace } from '../workspace';

export type ExternalKind = Exclude<RuntimeKind, 'native'>;
export interface BridgeSpec {
  url: string;
  /** Set only for the file transport. The helper gets this path privately. */
  tokenFile: string | null;
}
export interface ExternalStart {
  sessionId: string;
  agentId: string;
  credentialId: string | null;
  installation: InstallKind;
  cwd: string;
  hostId: string | null;
  drive: 'local' | 'ssh-channel';
  workspace: Workspace;
  model: { slug: string; effort: EffortLevel | null };
  permissionMode: PermissionMode;
  instructions: string;
  bridge: BridgeSpec | null;
  resumeExternalId?: string;
  signal: AbortSignal;
}
export interface ExternalTurn {
  runId: string;
  turnId: string;
  message: string;
  signal: AbortSignal;
}
export interface RuntimeHandle {
  sessionId: string;
  agentId: string;
  readonly externalId: string | null;
}
export interface ExternalOneShot {
  credentialId: string;
  model: ExternalStart['model'];
  system: string;
  prompt: string;
  maxOutputTokens: number;
  signal: AbortSignal;
}
/** L05 §3.1. A CLI can keep a process after a turn and can own multiple agent sessions. */
export interface ExternalRuntime {
  readonly kind: ExternalKind;
  capabilities(input: { credentialId: string | null }): Promise<RuntimeCapabilities>;
  start(input: ExternalStart): Promise<RuntimeHandle>;
  send(handle: RuntimeHandle, turn: ExternalTurn): Promise<void>;
  steer(handle: RuntimeHandle, turn: ExternalTurn): Promise<'injected' | 'queued'>;
  interrupt(handle: RuntimeHandle, reason: InterruptReason): Promise<void>;
  resume(handle: RuntimeHandle): Promise<void>;
  compact(handle: RuntimeHandle): Promise<'started' | 'unsupported'>;
  dispose(handle: RuntimeHandle): Promise<void>;
  events(handle: RuntimeHandle): AsyncIterable<RuntimeEvent>;
  oneShot(input: ExternalOneShot): Promise<{ text: string; usage: UsageCounts | null }>;
}
