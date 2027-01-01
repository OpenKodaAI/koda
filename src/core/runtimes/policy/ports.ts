import type { Buffer } from 'node:buffer';
import type { Duplex } from 'node:stream';
import type { PermissionMode } from '@koda/contracts/entities/common';
import type { EnforcementRowKey } from '@koda/contracts/entities/runtime';
import type { Db, ChangeFeed, EventStore } from '../../db';
import type { Clock, IdGenerator } from '../../kernel';
import type { RowMac } from '../../secrets';
import type { createRuntimeInstalls } from '../install';
import type { createRuntimePolicy } from './consent';
import type { ModelToolDefinition } from '../../tools';
import type { ExternalKind, ExternalStart, ExternalTurn, RuntimesService } from '../ports';
import type { RuntimeMediation } from './mediation';

export type PolicyTarget = Parameters<RuntimesService['acknowledgeFullAccess']>[0]['target'];
/** Why an agent CLI on a host works without the bridge (L05 §5.14.2 items 4 and 6). */
export type BridgeReason = 'runtime.bridge_forward_refused' | 'runtime.helper_unavailable';

export interface PolicyFacts {
  runtime: ExternalKind;
  targetKey: string;
  agentId: string;
  mode: PermissionMode;
  mediation: 'http-hook' | 'helper' | 'none' | 'handler' | 'acp';
  sandboxed: boolean;
  systemLogin: boolean;
  bridge: boolean;
  reportsUsage: boolean;
  ackVersion: number;
  externalAcks: unknown;
  /** Only improvements verified by the bundled registry for this target. */
  verified?: readonly EnforcementRowKey[];
}
export interface RunCaps {
  unattended?: boolean;
  tainted?: boolean;
  device?: boolean;
  external?: boolean;
}
export interface PolicyDeps {
  db: Db;
  feed: ChangeFeed;
  events: EventStore;
  clock: Clock;
  ids: IdGenerator;
  rowMac: RowMac;
  platform: string;
  resolve(target: PolicyTarget): PolicyFacts;
  revoked(runtime: ExternalKind, targetKey: string): void;
}

export interface HostRuntimeDispatchDeps {
  installs: Pick<ReturnType<typeof createRuntimeInstalls>, 'hostFacts'>;
  policy: Pick<ReturnType<typeof createRuntimePolicy>, 'dispatch'>;
}

export interface BridgeDeps {
  clock: Clock;
  random(n: number): Buffer;
  sessionId: string;
  processId: string;
  namespace?: string;
  mediation: RuntimeMediation;
  active(): { start: ExternalStart; turn: ExternalTurn; pid: number } | null;
  startup?(): { start: ExternalStart; tools: readonly ModelToolDefinition[] } | null;
  rejected(count: number): void;
  crossSession(): void;
  tokenFile?: string;
  verifyTokenDir?(): Promise<void>;
  socket?: string;
  helper?: boolean;
}

export type ForwardTarget = { socketPath: string } | { host: '127.0.0.1'; port: number };

export interface ForwardReservation {
  readonly channel: ForwardChannel;
  readonly endpoint: unknown;
  readonly signal: AbortSignal;
  /** Only the host's private stdin bootstrap may stage this file. */
  stageToken(path: string, value: string, signal: AbortSignal): Promise<void>;
  /** Drain pending staging and remove only the reservation's own state. */
  close(): Promise<void>;
}

/** One authenticated exec channel and its private namespace directory, per physical launch. */
export interface ForwardChannel {
  readonly start: ExternalStart;
  readonly hostId: string;
  readonly processId: string;
  readonly namespace: string;
  readonly runRoot: string;
  /**
   * Where the socket is when its path in the folder of the process would be too long (R4841). Null
   * when there is no short enough place: the port is next then, as after a refusal (R4842).
   */
  readonly socketPath?: string | null;
  readonly helper: boolean;
  /** From the verified installation on this host, independent of the helper binary. */
  readonly mediation: Exclude<PolicyFacts['mediation'], 'http-hook'>;
  readonly signal: AbortSignal;
  readonly reservation: ForwardReservation | null;
  /** Keep ownership of pending work through refusal, failure or cancellation before the grant. */
  reserve(
    target: ForwardTarget,
    receive: (lease: ForwardReservation, destination: unknown, stream: Duplex) => void,
    signal: AbortSignal,
  ): Promise<ForwardReservation | 'refused'>;
}
