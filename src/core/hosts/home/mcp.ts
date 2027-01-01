import * as z from 'zod';
import type { Db, WriteTx } from '../../db';
import { asKodaError, KodaError, type Logger } from '../../kernel';
import type { HomeCalls, IsOver } from './calls';
import type { HomeReply, HomeRun, McpCall } from './ports';

/**
 * `home.mcp.call` (L24b §5.19, §5.20): the desktop decides, asks its person when it has to, and
 * makes the call once. The call outlives the link and this Core: a repeat waits for the same
 * answer, or gets it from its row.
 */

export interface PreparedMcp {
  /** The server and the account that the rules of here chose for the call. */
  owners: readonly string[];
  /** What was approved: the tool, its definition, its classes and the account. */
  binding: string;
  /** With the rules as they are now. `again`: a person said yes, and only a refusal counts. */
  decide(tx: WriteTx, again: boolean): 'allow' | 'ask' | 'deny';
  /** After `ask`. The question of this computer, with its own words. */
  raise(tx: WriteTx): string;
  execute(): Promise<{ output: unknown; untrusted: boolean; failed: boolean }>;
}
export interface McpOwner {
  prepare(run: Omit<HomeRun, 'grants'>, call: McpCall): Promise<PreparedMcp>;
}

const TOOL = 'mcp';
const Parked = z.object({
  mcp: z.object({ serverId: z.string(), tool: z.string(), input: z.unknown() }),
  hostVerdict: z.enum(['allow', 'ask']),
  agentId: z.string(),
  sessionId: z.string(),
  binding: z.string(),
  approvalId: z.string().optional(),
  /** It may have happened from here on. */
  started: z.literal(true).optional(),
});
type Parked = z.infer<typeof Parked>;
interface Job {
  run: Omit<HomeRun, 'grants'>;
  call: McpCall;
}
type State = 'pending' | 'allowed' | 'ended';

const failed = (code: string, params?: Record<string, string | number>): HomeReply => ({
  status: 'failed',
  code,
  ...(params ? { params } : {}),
});

export function createMcpCalls(deps: {
  db: Db;
  logger: Logger;
  calls: Pick<HomeCalls, 'find' | 'save' | 'pending' | 'isServed'>;
  owner: McpOwner;
}) {
  const { db, calls, owner, logger } = deps;
  /** Who waits for the end of a call here. The link of one that is gone waits no more. */
  const waiting = new Map<string, Set<(reply: HomeReply) => void>>();
  const busy = new Set<string>();
  const keyOf = ({ run, call }: Job) => `${run.hostId} ${call.callId}`;

  function save(
    tx: WriteTx,
    { run, call }: Job,
    outcome: 'applied' | 'denied' | 'failed',
    answer: HomeReply,
  ): void;
  function save(
    tx: WriteTx,
    job: Job,
    outcome: 'pending_approval',
    answer: null,
    payload: Parked,
  ): void;
  function save(
    tx: WriteTx,
    { run, call }: Job,
    outcome: 'applied' | 'denied' | 'failed' | 'pending_approval',
    answer: HomeReply | null,
    payload: Parked | null = null,
  ): void {
    const { hostId, rootRunId, runId } = run;
    calls.save(tx, {
      ...{ hostId, rootRunId, runId, callId: call.callId, tool: TOOL, seq: null },
      ...{ outcome, answer, payload },
    });
  }

  function end(job: Job, outcome: 'applied' | 'denied' | 'failed', reply: HomeReply): void {
    db.write((tx) => save(tx, job, outcome, reply));
    tell(job, reply);
  }
  function tell(job: Job, reply: HomeReply): void {
    const key = keyOf(job);
    for (const done of waiting.get(key) ?? []) done(reply);
    waiting.delete(key);
  }
  function refuse(job: Job, error: unknown): void {
    const { code, messageRef } = asKodaError(error);
    end(job, code === 'guardrail.denied' ? 'denied' : 'failed', failed(code, messageRef.params));
  }

  /** The run may have been stopped since it asked. Then nothing is done for it any more. */
  function requireServed({ run }: Job): void {
    if (!calls.isServed(run)) throw new KodaError('guardrail.denied');
  }

  async function execute(job: Job, prepared: PreparedMcp): Promise<void> {
    try {
      const { output, untrusted, failed: isError } = await prepared.execute();
      const result: HomeReply = { status: 'done', output, untrusted };
      end(job, 'applied', isError ? { ...result, isError: true } : result);
    } catch (error) {
      refuse(job, error);
    }
  }

  /** From the first request. A second one of the same name finds the row, or waits beside it. */
  async function begin(job: Job, grants: HomeRun['grants']): Promise<void> {
    const prepared = await owner.prepare(job.run, job.call);
    const { binding, owners } = prepared;
    // The name may belong to another server by now, and an agent can have several accounts.
    const given = grants.mcp.some(
      (one) => owners.includes(one.serverId) && one.tools.includes(job.call.tool),
    );
    if (!given) throw new KodaError('mcp.tool_changed');
    const { agentId, sessionId } = job.run;
    const { serverId, tool, input, hostVerdict } = job.call;
    const parked = { mcp: { serverId, tool, input }, hostVerdict, agentId, sessionId, binding };
    const decision = db.writeDurable((tx) => {
      requireServed(job);
      const verdict = prepared.decide(tx, false);
      if (verdict === 'ask')
        save(tx, job, 'pending_approval', null, { ...parked, approvalId: prepared.raise(tx) });
      if (verdict === 'allow')
        save(tx, job, 'pending_approval', null, { ...parked, started: true });
      return verdict;
    });
    if (decision === 'deny') throw new KodaError('guardrail.denied');
    if (decision === 'allow') await execute(job, prepared);
  }

  /** The person said yes, perhaps while the link was away or before this Core began. */
  async function allowed(job: Job, parked: Parked): Promise<void> {
    const prepared = await owner.prepare(job.run, job.call);
    if (prepared.binding !== parked.binding) throw new KodaError('mcp.tool_changed');
    db.writeDurable((tx) => {
      requireServed(job);
      if (prepared.decide(tx, true) === 'deny') throw new KodaError('guardrail.denied');
      save(tx, job, 'pending_approval', null, { ...parked, started: true });
    });
    await execute(job, prepared);
  }

  function work(job: Job, what: () => Promise<void>): void {
    const key = keyOf(job);
    if (busy.has(key)) return;
    busy.add(key);
    void what()
      .catch((error: unknown) => refuse(job, error))
      .catch((error: unknown) => logger.error('mcp call of a host', { error }))
      .finally(() => busy.delete(key));
  }

  function* open(): Generator<{ job: Job; parked: Parked }> {
    for (const row of calls.pending()) {
      if (row.tool !== TOOL) continue;
      const parked = Parked.parse(row.payload);
      const { hostId, runId, rootRunId, callId } = row;
      const { agentId, sessionId, hostVerdict, mcp } = parked;
      const call: McpCall = { callId, hostVerdict, ...mcp, input: mcp.input };
      yield { job: { run: { hostId, runId, rootRunId, agentId, sessionId }, call }, parked };
    }
  }

  return {
    call(run: HomeRun, call: McpCall, signal: AbortSignal | undefined): Promise<HomeReply> {
      const { grants, ...asker } = run;
      const job: Job = { run: asker, call };
      const row = calls.find(run.hostId, call.callId);
      if (row && (row.tool !== TOOL || row.runId !== run.runId))
        return Promise.reject(new KodaError('rpc.forbidden'));
      if (row && row.outcome !== 'pending_approval')
        return Promise.resolve(row.answer as HomeReply);
      const key = keyOf(job);
      const answer = new Promise<HomeReply>((resolve, reject) => {
        const there = waiting.get(key) ?? new Set();
        waiting.set(key, there.add(resolve));
        signal?.addEventListener(
          'abort',
          () => {
            there.delete(resolve);
            reject(new KodaError('rpc.cancelled'));
          },
          { once: true },
        );
      });
      if (!row) work(job, () => begin(job, grants));
      return answer;
    },
    /** Approvals may have been answered, or have run out. */
    look(stateOf: (approvalId: string) => State): void {
      for (const { job, parked } of open()) {
        if (parked.started || !parked.approvalId || busy.has(keyOf(job))) continue;
        const state = stateOf(parked.approvalId);
        if (state === 'allowed') work(job, () => allowed(job, parked));
        if (state === 'ended') refuse(job, new KodaError('guardrail.denied'));
      }
    },
    /**
     * A run is over, and so are its questions that nobody answered. A call that was begun goes on:
     * it may have happened.
     */
    over(tx: WriteTx, ended: IsOver, cancel: (approvalId: string) => void): void {
      for (const { job, parked } of open()) {
        if (parked.started || !ended(job.run)) continue;
        if (parked.approvalId) cancel(parked.approvalId);
        const reply = failed('guardrail.denied');
        save(tx, job, 'denied', reply);
        tx.afterCommit(() => tell(job, reply));
      }
    },
    /** What the Core before this one had begun: nobody knows whether it happened. */
    recover(): void {
      for (const { job, parked } of open())
        if (parked.started) end(job, 'failed', failed('run.outcome_unknown'));
    },
  };
}
export type McpCalls = ReturnType<typeof createMcpCalls>;
