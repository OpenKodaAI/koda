import * as z from 'zod';
import type { ApprovalAnswer } from '@koda/contracts/entities/approval';
import { ToolClassSchema } from '@koda/contracts/entities/tool';
import type { WriteTx } from '../../db';
import type {
  ApprovalCalls,
  Approvals,
  CallDenial,
  Decision,
  DecisionInput,
  RaiseApprovalInput,
} from '../../guardrails';
import { KodaError, type Logger } from '../../kernel';
import type { ReplayArgs, ToolApprovals, ToolCallRequest } from '../../tools';
import type { EngineCtx } from '../runs/context';
import type { RunTransitions } from '../runs/ports';

/**
 * The call side of an approval (L09 §5.8, L06 rows 6, 6a, 9–14), shared by T's pipeline and A:
 * raising a call's approval moves its run (`approval_requested`, `unknown_raised`), the pipeline
 * waits on it, and A settles it (answer, expiry, cancel, supersede). A settle with no waiter (the
 * Core restarted, or Retry of an expired call, row 13) records a single-use grant: the next
 * dispatch runs that call again without asking (`allow`), or the denial stands (`deny`).
 */

type WaitResult = ApprovalAnswer | 'expired' | 'cancelled';

/** The pipeline's late part A needs: resolving an `unknown` call (L06 §6.2). */
export interface UnknownResolver {
  resolveUnknown(stepId: string, answer: 'happened' | 'skip'): unknown;
  runAgain(call: ToolCallRequest, signal: AbortSignal): Promise<unknown>;
  /** Only the pipeline can recover and verify a call's exact arguments (L08 §5.6). */
  replayArgs(stepId: string): ReplayArgs;
}

export interface CallApprovals {
  /** T's `ToolApprovals` (A's raise plus the wait). */
  tool: ToolApprovals;
  /** A's `ApprovalCalls`. */
  calls: ApprovalCalls;
  /** Keep the prepared facts for a possible Retry. */
  decide(input: DecisionInput): Decision;
  /** The calls of a run allowed by Retry while no one waited (row 13), consumed. */
  takeGrants(runId: string): ToolCallRequest[];
  /** Resolves once the run's `run_again` calls in flight have ended (row 19b, L06 §6.2). */
  settled(runId: string): Promise<void>;
  /**
   * Cuts the run's `run_again` executions (stop, kill switch, quit; L06 §5.5, row 19, L01 §5.5):
   * they run under a controller of their run, never an orphan one (adv-m3 engine #10).
   */
  abort(runId: string, reason: 'stop' | 'kill' | 'quit'): void;
  abortAll(reason: 'kill' | 'quit'): void;
  /** Resolves once every `run_again` in flight has ended (the quit drain waits for it). */
  drained(): Promise<void>;
}

const MAX_KEPT_FACTS = 1_024;
const CALL_KINDS: ReadonlySet<string> = new Set(['tool', 'instructions.write', 'egress']);
const ClassesSchema = z.array(ToolClassSchema);

interface CallRow {
  step_id: string;
  run_id: string;
  session_id: string;
  agent_id: string;
  tool_name: string;
  provider_call_id: string | null;
  args_digest: string;
  classes: string;
  status: string;
  executor: string;
  view_kind: string;
}

export function createCallApprovals(deps: {
  ctx: EngineCtx;
  transitions: RunTransitions;
  approvals: Approvals;
  decide(input: DecisionInput): Decision;
  unknown: () => UnknownResolver;
  logger?: Logger | undefined;
}): CallApprovals {
  const { ctx } = deps;
  const waiters = new Map<string, (result: WaitResult) => void>();
  /** Retry grants by run: the step ids whose call may run once without asking. */
  const grants = new Map<string, Set<string>>();
  /**
   * The facts the pipeline prepared for each decided call (paths resolved, shell env and cwd), so a
   * Retry decides again with them (guardrails fixer's request); after a restart `decide` derives
   * them strictly from the args. Bounded, oldest dropped.
   */
  const preparedFacts = new Map<string, NonNullable<DecisionInput['facts']>>();
  const keepFacts = (stepId: string, facts: DecisionInput['facts']) => {
    if (!facts) return;
    preparedFacts.delete(stepId);
    preparedFacts.set(stepId, facts);
    while (preparedFacts.size > MAX_KEPT_FACTS) {
      const oldest = preparedFacts.keys().next();
      if (oldest.done) break;
      preparedFacts.delete(oldest.value);
    }
  };
  /** `run_again` executions in flight, by run: the driver waits for them before the next step. */
  const runningAgain = new Map<string, Promise<void>>();
  /** The controller each run's `run_again` executions run under. */
  const againCtl = new Map<string, AbortController>();
  const controllerOf = (runId: string) => {
    const current = againCtl.get(runId);
    if (current && !current.signal.aborted) return current;
    const next = new AbortController();
    againCtl.set(runId, next);
    return next;
  };
  const select = ctx.db.conn.prepare(
    `select step_id, run_id, session_id, agent_id, tool_name, provider_call_id,
       args_digest, classes, status, executor, view_kind from tool_calls where step_id = ?`,
  );
  const row = (stepId: string) => select.get(stepId) as CallRow | undefined;
  const classesOf = (r: CallRow) => {
    const parsed = ClassesSchema.safeParse(JSON.parse(r.classes));
    return parsed.success ? parsed.data : [];
  };
  /** A replay needs the call's exact args: refused with their code when they cannot be read. */
  const exactArgs = (stepId: string): Record<string, unknown> => {
    const exact = deps.unknown().replayArgs(stepId);
    if (exact.kind === 'ok') return exact.args;
    throw new KodaError(exact.code, { params: { reason: 'call_args' } });
  };
  const resolve = (approvalOrStep: string, result: WaitResult, tx: WriteTx) => {
    tx.afterCommit(() => {
      const waiter = waiters.get(approvalOrStep);
      if (waiter) {
        waiters.delete(approvalOrStep);
        waiter(result);
      }
    });
  };

  const tool: ToolApprovals = {
    raise(input: RaiseApprovalInput, tx) {
      const raised = deps.approvals.raise(input, tx);
      if (input.runId !== null && !input.mcpApp) {
        const event =
          input.kind === 'outcome_unknown'
            ? 'unknown_raised'
            : CALL_KINDS.has(input.kind)
              ? 'approval_requested'
              : null;
        if (event) deps.transitions.apply(input.runId, event, 'system', {}, tx);
      }
      return raised;
    },
    wait(approvalId, signal) {
      const stepId = ctx.db.conn
        .prepare('select step_id from approvals where id = ?')
        .pluck()
        .get(approvalId) as string | null | undefined;
      const state = ctx.db.conn
        .prepare('select state, answer from approvals where id = ?')
        .get(approvalId) as { state: string; answer: string | null } | undefined;
      // Already resolved (answered before the wait began, or found after a restart).
      if (!state) return Promise.resolve('cancelled');
      if (state.state === 'expired') return Promise.resolve('expired');
      if (state.state !== 'pending') {
        const answer = state.answer;
        return Promise.resolve(
          answer === 'allow-once' || answer === 'always-allow' ? answer : 'deny',
        );
      }
      return new Promise<WaitResult>((done) => {
        const key = stepId ?? approvalId;
        const onAbort = () => {
          waiters.delete(key);
          done('cancelled');
        };
        if (signal.aborted) {
          done('cancelled');
          return;
        }
        signal.addEventListener('abort', onAbort, { once: true });
        waiters.set(key, (result) => {
          signal.removeEventListener('abort', onAbort);
          done(result);
        });
      });
    },
  };

  const calls: ApprovalCalls = {
    info(stepId) {
      const r = row(stepId);
      if (!r) return undefined;
      return {
        status: r.status,
        argsDigest: r.args_digest,
        executor: r.executor === 'runtime' ? 'runtime' : 'koda',
        classes: classesOf(r),
      };
    },
    settle(stepId, outcome, tx) {
      const reason: CallDenial | null = outcome.kind === 'deny' ? outcome.reason : null;
      const result: WaitResult =
        outcome.kind === 'allow'
          ? 'allow-once'
          : reason === 'approval_expired'
            ? 'expired'
            : reason === 'kill_switch'
              ? 'cancelled'
              : 'deny';
      if (!waiters.has(stepId) && outcome.kind === 'allow') {
        // Row 13: Retry allowed a call nobody waits for any more; the next dispatch runs it. The
        // grant exists only once the answer commits: a rolled-back answer grants nothing.
        const r = row(stepId);
        if (r && r.executor !== 'runtime' && r.view_kind !== 'mcp-app') {
          exactArgs(stepId);
          tx.afterCommit(() => {
            const set = grants.get(r.run_id) ?? new Set<string>();
            set.add(stepId);
            grants.set(r.run_id, set);
          });
        }
      }
      resolve(stepId, result, tx);
    },
    resolveUnknown(stepId, resolution, tx) {
      if (resolution === 'run_again' && row(stepId)?.executor === 'runtime')
        throw new KodaError('approval.invalid_answer');
      // `run_again` only with the exact args; else the answer is refused and the card stays.
      const args = resolution === 'run_again' ? exactArgs(stepId) : null;
      tx.afterCommit(() => {
        const resolver = deps.unknown();
        if (resolution === 'run_again') {
          const r = row(stepId);
          if (!r || !args) return;
          const call: ToolCallRequest = {
            runId: r.run_id,
            stepId,
            sessionId: r.session_id,
            agentId: r.agent_id,
            toolName: r.tool_name,
            providerCallId: r.provider_call_id,
            args,
          };
          const again = resolver
            .runAgain(call, controllerOf(r.run_id).signal)
            .then(() => undefined)
            .catch((error: unknown) => {
              deps.logger?.warn('run again failed', { stepId, error });
            });
          const prior = runningAgain.get(r.run_id) ?? Promise.resolve();
          const both = Promise.all([prior, again]).then(() => undefined);
          runningAgain.set(r.run_id, both);
          void both.then(() => {
            if (runningAgain.get(r.run_id) !== both) return;
            runningAgain.delete(r.run_id);
            againCtl.delete(r.run_id);
          });
          return;
        }
        resolver.resolveUnknown(stepId, resolution);
      });
    },
    decideAgain(stepId) {
      const r = row(stepId);
      if (!r || r.executor === 'runtime' || r.view_kind === 'mcp-app') return undefined;
      const facts = preparedFacts.get(stepId);
      return deps.decide({
        runId: r.run_id,
        stepId,
        agentId: r.agent_id,
        sessionId: r.session_id,
        toolName: r.tool_name,
        classes: classesOf(r),
        argsDigest: r.args_digest,
        args: exactArgs(stepId),
        ...(facts ? { facts } : {}),
      });
    },
  };

  return {
    tool,
    calls,
    decide(input) {
      keepFacts(input.stepId, input.facts);
      return deps.decide(input);
    },
    settled: (runId) => runningAgain.get(runId) ?? Promise.resolve(),
    abort(runId, reason) {
      againCtl.get(runId)?.abort(reason);
    },
    abortAll(reason) {
      for (const ctl of againCtl.values()) ctl.abort(reason);
    },
    drained: () => Promise.allSettled([...runningAgain.values()]).then(() => undefined),
    takeGrants(runId) {
      const set = grants.get(runId);
      grants.delete(runId);
      const out: ToolCallRequest[] = [];
      for (const stepId of set ?? []) {
        const r = row(stepId);
        if (!r || r.executor === 'runtime') continue;
        const exact = deps.unknown().replayArgs(stepId);
        if (exact.kind !== 'ok') {
          deps.logger?.warn('retry grant without its exact args', { stepId, code: exact.code });
          continue;
        }
        const next = ctx.ids.next('stp');
        out.push({
          runId,
          stepId: next,
          retry: { from: stepId, stepId: next, binding: exact.binding },
          sessionId: r.session_id,
          agentId: r.agent_id,
          toolName: r.tool_name,
          // A new call of the run: keyed by its own step id in the history (L07 §5.1).
          providerCallId: null,
          args: exact.args,
        });
      }
      return out;
    },
  };
}
