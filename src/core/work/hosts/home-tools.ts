import type { Principal } from '@koda/contracts/principal';
import type { WriteTx } from '../../db';
import type { HomeTool, Recorded } from './ports';

/**
 * What the owners of tasks, routines, memory, skills and channels do for a run that is not here (L24b §5.19). Each
 * keeps its own rules. `recorded` is absent for a run that is asking right now.
 */

export interface HomeCaller {
  agentId: string;
  sessionId: string;
  rootRunId: string;
  ended: boolean;
}

export interface HomeRequest {
  /** What it says about itself is never enough: every call of a host is tainted by it (R79). */
  hostId: string;
  runId: string;
  callId: string;
  tool: HomeTool;
  input: unknown;
  recorded?: Recorded | undefined;
}

export interface Verdict {
  decision: 'allow' | 'ask' | 'deny';
  reasons: string[];
}

export interface HomeWorker {
  workerRunId: string;
  sessionId: string;
}

export type HowItRuns = 'waits' | 'alone' | { own: Principal };

export interface HomeResult {
  output: unknown;
  /** The answer contains words from outside, so the reader is tainted by it. */
  untrusted: boolean;
}

export interface HomeTools {
  caller(runId: string): HomeCaller | undefined;
  /** Parses the input as the tool of a local run does; throws `rpc.invalid_input`. */
  parse(tool: HomeTool, input: unknown): unknown;
  /** What the run had read when it asked. It never lowers what is known here. */
  raise(tx: WriteTx, sessionId: string, recorded: Pick<Recorded, 'taint' | 'sources'>): void;
  /** L09 over the stricter of the recorded and the current state, with its audit row. */
  decide(tx: WriteTx, request: HomeRequest): Verdict;
  tasks(tx: WriteTx, request: HomeRequest, created: number): HomeResult;
  routines(tx: WriteTx, request: HomeRequest): HomeResult;
  /**
   * Memories and skills. Each keeps its own receipt for the call, because it cannot join a
   * transaction. `pending`: it became an approval.
   */
  alone(request: HomeRequest, askReasons: string[]): Promise<{ output: unknown; pending: boolean }>;
  delegate(tx: WriteTx, request: HomeRequest, how: HowItRuns): HomeWorker;
  /** `worker`: the one it started, for whoever has to place it. */
  channel(tx: WriteTx, request: HomeRequest): { output: unknown; worker: HomeWorker | null };
  /** The end of a worker, as its caller reads it; undefined while it goes on. */
  workerResult(workerRunId: string): (HomeResult & { failed: boolean }) | undefined;
  /** Nothing is left of the run budget of this tree (L09 §5.13). */
  rootSpent(rootRunId: string): boolean;
}
