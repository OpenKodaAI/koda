import type { PermissionMode } from '@koda/contracts/entities/common';
import type { EnforcementView } from '@koda/contracts/entities/guardrails';
import type { RuntimeEvent, RuntimeKind } from '@koda/contracts/entities/runtime';
import type { InstallKind } from '@koda/contracts/entities/runtime-access';
import type { AssemblerPorts, createCompactions } from '../../context';
import type { WriteTx } from '../../db';
import type { ApprovalsService } from '../../guardrails';
import type { DomainBus } from '../../kernel';
import type { ModelPolicy, ResolvedRole } from '../../model-policy';
import type {
  ExternalRuntime,
  ExternalKind,
  ExternalStart,
  ExternalTurn,
  NativeRuntime,
} from '../../runtimes';
import type { Blobs } from '../../storage';
import type { ToolApprovals } from '../../tools';
import type { UsageLedger } from '../../usage';
import type { RoutedCredential } from '../runner/ports';

export type CliRoute = Partial<RoutedCredential>;

/** The switch picker and intake need the same credential lookup as a resumed turn. */
export interface CliChoice extends CliRoute {
  sessionId: string | null;
  agentId: string;
  modelId: string;
  connectionId: string;
}
export interface CliRequest extends CliChoice {
  sessionId: string;
  conversationId: string;
  mode: PermissionMode;
  unattended: boolean;
  external: boolean;
  device: boolean;
  tainted: boolean;
  /** Only for the intake of a run that opens its session: `sessionId` is not stored yet (R4190). */
  opensSession?: boolean;
  /** Only with `opensSession`: the first delivery of a sender writes its thread with the run (R4307). */
  opensThread?: { hostId: string | null };
}
export interface CliTarget {
  runtime: ExternalKind;
  skillsSynced?: boolean;
  credentialId: string;
  hostId: string | null;
  installation: InstallKind;
  revision: string;
  mediation: 'http-hook' | 'helper' | 'none' | 'handler' | 'acp';
  /** What the peer is started with. */
  mode: PermissionMode;
  /** The mode of the run, where it is more than that: Koda answers what the peer asks with it. */
  decides?: PermissionMode;
  ackId: string | null;
  /** Why it works without the bridge, on a host that has no way back (L05 §5.14.2 items 4, 6). */
  unbridged?: 'runtime.bridge_forward_refused' | 'runtime.helper_unavailable' | null;
  /** What a host does not guarantee, so that full access was lowered there (L05 §5.14.3). */
  capped?: readonly string[];
  view: EnforcementView;
  providerLabel: string;
}
export interface CliLease {
  /** One canonical physical root, shared by skills, workspace and watcher. */
  cwd: string;
  readonly outputDir: string;
  workspace: ExternalStart['workspace'];
  valid(): boolean;
  beforeTurn(runId: string, signal: AbortSignal): Promise<void>;
  attachments?(runId: string): readonly string[];
  afterTurn(runId: string): Promise<void>;
  release(): Promise<void>;
}
export interface CliDeps {
  domainBus: DomainBus;
  streamRedactor(): { push(text: string): string; end(): string };
  runtimes: {
    select(installation: InstallKind): ExternalRuntime;
    hasMediated(runId: string, callId: string): boolean;
    releaseMediated(turn: ExternalTurn): void;
  };
  /** Pure lookup. Resolve by credential rather than model profile alone. */
  kind(input: CliChoice): RuntimeKind;
  /** Signed installation facts plus the result of policy.dispatch for this turn. */
  authorize(input: CliRequest): CliTarget;
  /** A desktop follows the log of each session here by its name, so no run ever leaves its session. */
  followed?: boolean;
  lease(
    input: CliRequest & { runId: string; target: CliTarget; signal: AbortSignal },
  ): Promise<CliLease>;
  context: Pick<
    AssemblerPorts,
    'agents' | 'runs' | 'resources' | 'profiles' | 'messages' | 'redactor' | 'envelope'
  >;
  blobs: Pick<Blobs, 'put' | 'removeRef'>;
  role: Pick<ModelPolicy, 'resolveRole'>;
  /** The same role path as title generation, including ledger attribution. */
  oneShot(
    request: Parameters<NativeRuntime['oneShot']>[0],
    scope: { forModelId: string; role: ResolvedRole },
  ): ReturnType<NativeRuntime['oneShot']>;
  ledger: Pick<UsageLedger, 'record'>;
  cliUsage(
    credentialId: string,
    windows: Extract<RuntimeEvent, { type: 'rate_limit.reported' }>['windows'],
  ): void;
  runtimeReport: ReturnType<typeof createCompactions>['runtimeReport'];
  approvals: Pick<ApprovalsService, 'endTurn' | 'reraiseBeforeTurn' | 'cancel'> & {
    retryApprovalId?(runId: string): string | undefined;
  };
  toolApprovals: Pick<ToolApprovals, 'raise'>;
  cancelInputs(runId: string, tx: WriteTx): void;
}
