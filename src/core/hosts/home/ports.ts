import type { HomeGrants } from '@koda/contracts/link/run-bundle';
import type { Db, EventPublisher, WriteTx } from '../../db';
import type { Clock, Logger } from '../../kernel';
import type { FillCall, FillReply } from '../computer';
import type { CoreLinks } from '../link/ports';
import type { SyncRows } from '../link/sync-row';

/**
 * What a run on a host asks of this desktop (L24b §3.2, §5.19). This module checks who asks and for
 * what, and keeps each answer. The owners decide and do the work, with the rules of this computer.
 */

/** A run of a host that passed the check. */
export interface HomeRun {
  hostId: string;
  runId: string;
  rootRunId: string;
  agentId: string;
  sessionId: string;
  grants: HomeGrants;
}

/** How the run was when it asked and nobody could answer (R77). It is what the host says. */
export interface HomeReplay {
  seq: number;
  recordedAt: number;
  taint: 'clean' | 'exposed' | 'tainted';
  sources: string[];
  instructionSource: 'owner' | 'agent' | 'external';
  unattended: boolean;
  mode: string;
  chainDepth: number;
  waits: boolean;
}

export interface HomeWrite {
  hostId: string;
  callId: string;
  rootRunId: string;
  runId: string;
  tool: string;
  input: unknown;
  replay?: HomeReplay;
}

/** What the host gets for a write. The tool there turns it into its result. */
export type HomeReply =
  | { status: 'done'; output: unknown; untrusted: boolean; isError?: true }
  | { status: 'pending_approval'; output: unknown }
  | { status: 'failed'; code: string; params?: Record<string, string | number> }
  | { status: 'worker'; workerRunId: string; where: 'host' | 'desktop' };

/** What a read found. `level` is how far it taints a session, when the owner knows it. */
export interface HomeFound {
  output: unknown;
  untrusted: boolean;
  level?: 'exposed' | 'tainted' | undefined;
}

export interface HomeOwners {
  /** Decides, applies and stores in one step. A repeat gets the stored answer. */
  write(call: HomeWrite): Promise<HomeReply>;
  /** Only the tools that change nothing. */
  read(
    run: HomeRun,
    tool: string,
    input: unknown,
    signal: AbortSignal | undefined,
  ): Promise<HomeFound>;
  /** What a run begins with, which no model asked for (L11 §5.5, L13 §5.6). */
  begin(
    run: HomeRun,
    from: 'memory' | 'knowledge',
    query: string,
    signal: AbortSignal | undefined,
  ): Promise<HomeFound>;
  mcp(run: HomeRun, call: McpCall, signal: AbortSignal | undefined): Promise<HomeReply>;
  /** One value of the vault for a field of a page on the host (L24b §5.20). */
  fill(run: HomeRun, call: FillCall, signal: AbortSignal | undefined): Promise<FillReply>;
  /** The skill that this agent means with the name, and the tree of runs that made it. */
  skill(agentId: string, name: string): { id: string; rootRunId: string | null } | undefined;
  routine(id: string): { rootRunId: string | null } | undefined;
  /** Whether a run of this session was given the file. */
  given(sessionId: string, blobId: string): boolean;
  bytes(
    blobId: string,
    offset: number,
    length: number,
  ): Promise<{ chunk: Uint8Array<ArrayBuffer>; final: boolean }>;
}

export interface McpCall {
  callId: string;
  serverId: string;
  tool: string;
  input: unknown;
  /** Shown to the person. It never decides (R79). */
  hostVerdict: 'allow' | 'ask';
}

export interface HostHomeDeps {
  db: Db;
  clock: Clock;
  logger: Logger;
  publisher: EventPublisher;
  cores: Pick<CoreLinks, 'step' | 'current' | 'onStatus'>;
  sync: SyncRows;
  /** Reads the list of the runs of the host to its end (§5.16 "Run headers"). */
  headers(hostId: string): Promise<void>;
  owners: HomeOwners;
  /** Whether this desktop has looked at the host. The rules for its runs name its folders. */
  probed(hostId: string): boolean;
  /** The kill switch of this desktop is engaged, or that of the host (§5.26). */
  killed(hostId: string): boolean;
  /** Whether the call has its answer here. */
  answered(hostId: string, callId: string): boolean;
  /** Forgets answers that nobody asks for again, in the transaction that learns it. */
  forget(tx: WriteTx, hostId: string, through: number): void;
}
