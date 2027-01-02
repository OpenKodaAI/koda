import { EffortLevelSchema } from '@koda/contracts/entities/common';
import { KodaError, isKodaError, type Logger } from '../../kernel';
import type { EngineCtx } from '../runs/context';
import type { MessageWriter, RunTransitions } from '../runs/ports';
import { checkDirective } from './directive';
import { createRoutedStep } from './model-routing';
import type { RunFacts } from './model-step';
import type { LimitVerdict, RunDriver, RunnerPorts } from './ports';
import { toolSessionLog } from './step-rows';
import { createFailures } from './failure';
import { createRunWatch, type RunWatch } from './watch';
import { createWaits, type Driving } from './waits';
import { loopSeedReader } from './seed';

/**
 * The run driver (L06 §4.1, §5.5 with L05 §5.2; package N). Per step: the step boundary (pause,
 * row 17s), a steer (new agent message, row 15/16), A's loop limits (row 7) and budgets (rows 28,
 * 28a), one model step (assembly, the call, the stream), then the step's tool calls through L08's
 * pipeline (L09 decides, A asks), until the model answers without calls (row 25). A provider
 * failure fails the run (row 26) or holds it `usage-limit` (row 27). Stop, the kill switch and a
 * graceful quit cut the call in flight through the run's signal (§5.5); the driver never writes a
 * transition the command already wrote.
 */

/** Tool call ends that A's consecutive-failure rule counts (done resets it). */
const COUNTED: ReadonlySet<string> = new Set(['done', 'failed', 'denied']);

interface RunRow {
  id: string;
  status: string;
  session_id: string;
  conversation_id: string;
  agent_id: string;
  model_id: string;
  effort: string;
  unattended: number;
  root_run_id: string | null;
  parent_run_id: string | null;
  steps_count: number;
  purpose: RunFacts['purpose'];
  task_id: string | null;
  automation_id: string | null;
  automation_run_id: string | null;
  project_id: string | null;
}

export interface DriverDeps {
  ctx: EngineCtx;
  transitions: RunTransitions;
  writer: MessageWriter;
  ports: RunnerPorts;
  logger?: Logger | undefined;
}

export function createRunDriver(deps: DriverDeps): RunDriver & {
  /** L08's `ToolSessionLog` over this driver's messages (the pipeline's S side). */
  toolLog: ReturnType<typeof toolSessionLog>;
  /** The run's open agent message (U's blocks go there). */
  messageOf(runId: string): string | null;
  openMessage(runId: string, agentId: string): string;
  catchUp(runId: string): void;
  /** L08's pipeline gate (adv-m3 r2 N1): waits until the run is `running`, terminal or aborted. */
  untilRunning(runId: string, signal: AbortSignal): Promise<'running' | 'ended' | 'aborted'>;
  /** The gate of a tool call (see `RunWatch`). */
  untilCallable: RunWatch['untilCallable'];
  untilEnded: ReturnType<typeof createRunWatch>['untilEnded'];
  close(): void;
} {
  const { ctx, transitions, writer, ports } = deps;
  const runs = new Map<string, Driving>();
  const watch = createRunWatch(ctx, ports.commits);
  const seedOf = loopSeedReader(ctx);
  const providerName = ctx.db.conn
    .prepare(
      `select c.name from runs r join provider_connections c on c.id = r.provider_connection_id
        where r.id = ?`,
    )
    .pluck();
  const failures = createFailures({
    transitions,
    commits: ports.commits,
    resetAt: (runId) => ports.usageReset?.resetAt(runId) ?? null,
    provider: (runId) => providerName.get(runId) as string | undefined,
    logger: deps.logger,
  });
  const readRun = ctx.db.conn.prepare(
    `select id, status, session_id, conversation_id, agent_id, model_id, effort, unattended,
       root_run_id, parent_run_id, steps_count, purpose, task_id, automation_run_id,
       (select automation_id from automation_runs a where a.id = runs.automation_run_id) automation_id,
       (select w.repo_id from conversations c join worktrees w on w.id = c.worktree_id
         where c.id = runs.conversation_id) project_id
     from runs where id = ?`,
  );
  const statusOf = (runId: string) =>
    (ctx.db.conn.prepare('select status from runs where id = ?').pluck().get(runId) as
      string | undefined) ?? 'cancelled';
  const toolLog = toolSessionLog(
    ctx,
    (runId) => runs.get(runId)?.messageId ?? opened.get(runId) ?? null,
  );
  const facts = (row: RunRow): RunFacts => {
    const agent = ports.agents.forRun({ agentId: row.agent_id, modelId: row.model_id });
    return {
      runId: row.id,
      rootRunId: row.root_run_id ?? row.id,
      purpose: row.purpose,
      work: {
        ...(row.task_id ? { taskId: row.task_id } : {}),
        ...(row.automation_id ? { automationId: row.automation_id } : {}),
        ...(row.automation_run_id ? { automationRunId: row.automation_run_id } : {}),
        ...(row.project_id ? { projectId: row.project_id } : {}),
      },
      parentRunId: row.parent_run_id,
      sessionId: row.session_id,
      conversationId: row.conversation_id,
      agentId: row.agent_id,
      modelId: row.model_id,
      effort: EffortLevelSchema.safeParse(row.effort).data ?? 'medium',
      unattended: row.unattended === 1,
      maxOutputTokens: agent.maxOutputTokens,
    };
  };

  /**
   * Rows 16, 16a: the steer closes the run's open requests, unless an `outcome_unknown` approval
   * is pending (16a): then nothing is superseded and the run's agent inputs stay open too.
   */
  const supersedeRequests = (runId: string) => {
    const status = statusOf(runId);
    // Row 16 also accepts a steer when the former wait has to hold for a free slot.
    if (!['running', 'waiting_approval', 'waiting_input', 'held'].includes(status)) return;
    ctx.db.write((tx) => {
      if (ports.approvals.supersede(runId, tx).steerWaits) return;
      ports.approvals.cancelInputs(runId, tx);
    });
  };

  /** Steer (L06 §5.5): cut the stream, or close the run's open requests (rows 16, 16a). */
  const onSteer = (runId: string) => {
    const st = runs.get(runId);
    if (!st) return;
    if (
      ctx.cli?.steer(runId, () => {
        finishMessage(st, 'steered');
        return newMessage(st, facts(readRun.get(runId) as RunRow));
      })
    ) {
      supersedeRequests(runId);
      return;
    }
    st.steered = true;
    st.stepCtl?.abort('steer');
    supersedeRequests(runId);
  };

  const waits = createWaits({
    ctx,
    transitions,
    ports,
    watch,
    statusOf,
    // A card of the run's own (a `limit` approval) is shown in the run's message (r2 N4).
    messageFor: (st, run) => st.messageId ?? newMessage(st, run),
  });
  const { askEgress, awaitAnswers, limitsAllow, park } = waits;

  /**
   * Agent messages opened for a run no driver drives yet (a call rehydrated before the drive shows
   * a block, adv-m3 engine #17): the drive adopts it as its first message.
   */
  const opened = new Map<string, string>();
  const newMessage = (st: Driving, run: RunFacts) => {
    const early = opened.get(run.runId);
    opened.delete(run.runId);
    st.messageId = early ?? writer.startAgentMessage(run.runId, run.agentId);
    return st.messageId;
  };

  /** Completes the run's open message; one S already completed (a stop) is left as it is. */
  const finishMessage = (st: Driving, status: 'complete' | 'stopped' | 'failed' | 'steered') => {
    const id = st.messageId;
    st.messageId = null;
    if (!id || !ctx.db.conn.open) return;
    try {
      // A held drive can exit before its next step boundary consumes the steer.
      writer.complete(id, st.steered && status === 'complete' ? 'steered' : status);
    } catch (error) {
      if (!isKodaError(error) || error.code !== 'message.not_found') throw error;
    }
  };

  /** On resume, unresolved row 6a calls and blocked hosts still precede the next model step. */
  async function settleCalls(st: Driving, run: RunFacts) {
    if (st.ctl.signal.aborted) return false;
    if ((await awaitAnswers(st, run)) && (await askEgress(st, run))) return true;
    if (!st.ctl.signal.aborted) {
      finishMessage(st, statusOf(run.runId) === 'cancelled' ? 'stopped' : 'complete');
    }
    return false;
  }

  async function budgetDecision(st: Driving, run: RunFacts, action: 'hold' | 'ask') {
    if (action === 'hold') {
      transitions.apply(run.runId, 'budget_hold', 'system');
      return false;
    }
    // A steer supersedes the current approval. The next step evaluates its own estimate.
    return (await park(st, run, 'budget')) === 'granted';
  }

  async function summaryBlocked(st: Driving, run: RunFacts, error: unknown) {
    if (!isKodaError(error) || error.code !== 'context.budget_paused') throw error;
    // Release the compaction job before parking. Reassemble after any extension
    // so the resumed request uses the new remaining balance.
    if (!st.ctl.signal.aborted && statusOf(run.runId) === 'running') {
      await budgetDecision(st, run, error.messageRef.params?.['scope'] === 'run' ? 'ask' : 'hold');
    }
    return { kind: 'gated' as const };
  }

  async function loop(st: Driving, run: RunFacts) {
    const step = createRoutedStep({ ctx, writer, ports, transitions });
    // The run's agent message opens with its first model step (or a card of the run's own), never
    // for a drive that ends before one: a held run tried again writes no empty message (r2 N4).
    // Row 13: a Retry that allowed an expired call runs it now, then the model sees its result.
    const granted = ports.retries?.takeGrants(run.runId) ?? [];
    if (granted.length > 0) await ports.tools.runStep(granted, st.ctl.signal);
    if (!(await settleCalls(st, run))) return;
    for (;;) {
      if (st.ctl.signal.aborted) return;
      if (statusOf(run.runId) !== 'running') {
        finishMessage(st, 'complete');
        return;
      }
      // Row 31b: the answer that the run was held for is the result of its call.
      if (ports.tools.continueHeld && !(await ports.tools.continueHeld(run, st.ctl.signal)))
        continue;
      // Row 17s: a pause asked for during the last step parks the run here.
      if (transitions.apply(run.runId, 'step_boundary', 'system').to === 'paused') {
        finishMessage(st, 'complete');
        return;
      }
      if (st.steered) {
        st.steered = false;
        // The next model step opens the run's next message.
        finishMessage(st, 'steered');
      }
      const allowed = await limitsAllow(st, run, ports.limits.step(run.runId));
      if (allowed === 'again') continue;
      if (allowed === 'stop') {
        finishMessage(st, statusOf(run.runId) === 'cancelled' ? 'stopped' : 'complete');
        return;
      }
      // A transfer or a result ended the work (L19 §3.3): the model has nothing left to say.
      if (ctx.channels()?.endsRun(run.runId)) {
        finishMessage(st, 'complete');
        transitions.apply(run.runId, 'final', 'system');
        return;
      }
      ports.urls?.noteUserUrls(run.runId);
      const stepCtl = new AbortController();
      st.stepCtl = stepCtl;
      const signal = AbortSignal.any([st.ctl.signal, stepCtl.signal]);
      const messageId = st.messageId ?? newMessage(st, run);
      const outcome = await step(run, messageId, {
        signal,
        gate: async (estimate) => {
          const call = { ...run, ...estimate };
          let verdict = await ports.budgets.admit(call, signal);
          if (verdict.kind === 'ask') {
            if (!(await budgetDecision(st, run, 'ask'))) return false;
            verdict = await ports.budgets.admit({ ...call, granted: true }, signal);
          }
          if (verdict.kind === 'ok') return verdict;
          if (verdict.kind !== 'cut') await budgetDecision(st, run, verdict.kind);
          return false;
        },
      }).catch((error: unknown) => summaryBlocked(st, run, error));
      st.stepCtl = null;
      if (outcome.kind === 'budget') {
        if (!st.ctl.signal.aborted && statusOf(run.runId) === 'running')
          await budgetDecision(st, run, outcome.action);
        continue;
      }
      if (outcome.kind === 'switch') {
        if (outcome.sessionId && outcome.sessionId !== run.sessionId) {
          finishMessage(st, 'stopped');
          run = facts(readRun.get(run.runId) as RunRow);
        } else run = { ...run, modelId: outcome.modelId };
        continue;
      }
      if (outcome.kind === 'failed') {
        fail(st, run.runId, outcome.error, outcome.resetAt);
        return;
      }
      if (outcome.kind === 'cut' || outcome.kind === 'gated') {
        if (st.ctl.signal.aborted) return;
        continue;
      }
      if (outcome.kind === 'final') {
        // A steer that arrived with the final answer continues the run (row 15).
        if (st.steered) continue;
        finishMessage(st, 'complete');
        transitions.apply(run.runId, 'final', 'system');
        void ports.titles?.afterFirstReply(run.runId).catch((error: unknown) => {
          deps.logger?.warn('title not generated', { error });
        });
        return;
      }
      const outcomes = await ports.tools.runStep(outcome.calls, st.ctl.signal);
      // L09 AC 29: the pipeline refused a call as the third `repeated_call` result.
      if (outcomes.some((o) => o.errorCode === 'limit.reached')) {
        throw new KodaError('limit.reached', { params: { limit: 'loop_detected' } });
      }
      let failuresVerdict: LimitVerdict | null = null;
      for (const result of outcomes) {
        // Only ended calls count; a refused repeat never ran (it is not a tool failure).
        if (!COUNTED.has(result.status) || result.errorCode === 'guardrail.repeated_call') continue;
        const verdict = ports.limits.afterToolCall(run.runId, result.status === 'done');
        if (verdict.kind === 'loop_detected') {
          throw new KodaError('limit.reached', { params: { limit: 'loop_detected' } });
        }
        if (verdict.kind === 'approval') failuresVerdict = verdict;
      }
      if (!(await settleCalls(st, run))) return;
      checkDirective(outcome.initial, outcomes);
      // L09 §5.12: consecutive failures ask a `limit` approval before the model goes on (row 7).
      if (failuresVerdict && statusOf(run.runId) === 'running') {
        const allowed = await limitsAllow(st, run, failuresVerdict);
        if (allowed === 'stop') {
          finishMessage(st, statusOf(run.runId) === 'cancelled' ? 'stopped' : 'complete');
          return;
        }
      }
    }
  }

  /** Rows 26, 27, 31 after a failure (`failure.ts`); a stopped or aborted run only ends its message. */
  function fail(st: Driving, runId: string, error: unknown, holdUntil: number | null = null) {
    if (!isKodaError(error)) deps.logger?.error('run driver failed', { runId, error });
    if (st.ctl.signal.aborted || statusOf(runId) !== 'running') {
      finishMessage(st, 'stopped');
      return;
    }
    failures.record(runId, error, holdUntil, (status) => finishMessage(st, status));
  }

  /**
   * A run driven afresh (a dispatch, or an answer or steer that returned it to `running` while no
   * driver waited on it: a pause, a restart): a `continue` the user gave its `limit` approval
   * meanwhile is granted (row 9), and a steer that arrived meanwhile closes the requests it
   * supersedes (rows 16, 16a).
   */
  function catchUp(runId: string, limits: boolean) {
    const cause = limits ? waits.unusedContinue(runId) : null;
    if (cause) ports.limits.continued(runId, cause);
    const steer = watch.lastSteer(runId);
    if (steer > 0 && waits.openBeforeSteer(runId, steer)) supersedeRequests(runId);
  }

  async function drive(runId: string, st: Driving) {
    const row = readRun.get(runId) as RunRow | undefined;
    if (!row || row.status !== 'running') return;
    let offSteer = () => undefined as void;
    try {
      // Inside the try (adv-m3 engine #12): a failure here fails the run instead of leaving it
      // `running` with no driver.
      const run = facts(row);
      const agent = ports.agents.forRun({ agentId: row.agent_id, modelId: row.model_id });
      // Seeded from the stored run, so a restart or a resume never resets the loop limits.
      ports.limits.begin(runId, {
        maxSteps: agent.maxSteps,
        maxRunMinutes: agent.maxRunMinutes,
        unattended: run.unattended,
        steps: row.steps_count,
        ...seedOf(runId),
      });
      ports.limits.enterRunning(runId);
      offSteer = watch.steers(runId, () => onSteer(runId));
      catchUp(runId, true);
      if (ctx.cli?.reraise(runId)) return;
      // §6.2 (adv-m3 r2 N3): a `run_again` answered while nobody drove the run (paused, held,
      // interrupted) may still execute; the model sees its result, never a placeholder.
      const before = ctx.git?.begin(runId, st.ctl.signal);
      if (before) {
        await before;
        if (st.ctl.signal.aborted || statusOf(runId) !== 'running') return;
      }
      await ports.retries?.settled?.(runId);
      const ready = ctx.cli
        ? await ctx.cli.boundary(run, st.ctl.signal, ports.routing?.select(run) ?? null)
        : run;
      await loop(st, ready);
    } catch (error) {
      // A Core that closed under the run (quit, test teardown) has no database to record it in:
      // boot recovery finds the run `running` of another boot (L06 §6.1 step 2).
      if (
        ctx.db.conn.open &&
        isKodaError(error) &&
        error.code === 'context.cancelled' &&
        statusOf(runId) === 'running'
      )
        transitions.apply(runId, 'step_boundary', 'system');
      if (ctx.db.conn.open) fail(st, runId, error);
    } finally {
      ctx.git?.leave(runId);
      offSteer();
      ports.limits.leaveRunning(runId);
      if (ctx.db.conn.open) {
        const status = statusOf(runId);
        if (['completed', 'failed', 'cancelled'].includes(status)) {
          ports.limits.end(runId);
          ports.egress?.end(runId);
        }
      }
    }
  }

  const driver = {
    toolLog,
    untilEnded: watch.untilEnded,
    untilRunning: (runId: string, signal: AbortSignal) => watch.untilRunning(runId, signal),
    untilCallable: (runId: string, signal: AbortSignal) => watch.untilCallable(runId, signal),
    messageOf: (runId: string) => runs.get(runId)?.messageId ?? opened.get(runId) ?? null,
    /** The run's open agent message, opened now when there is none (a rehydrated call's block). */
    openMessage(runId: string, agentId: string): string {
      const current = runs.get(runId)?.messageId ?? opened.get(runId);
      if (current) return current;
      const id = writer.startAgentMessage(runId, agentId);
      opened.set(runId, id);
      return id;
    },
    start(runId: string): Promise<void> {
      const current = runs.get(runId);
      if (current) {
        // A hold that ended while this drive still stops would leave the run with no driver.
        current.again = true;
        return current.done;
      }
      const st: Driving = {
        again: false,
        ctl: new AbortController(),
        stepCtl: null,
        messageId: null,
        steered: false,
        done: Promise.resolve(),
      };
      runs.set(runId, st);
      st.done = drive(runId, st).finally(() => {
        if (runs.get(runId) === st) runs.delete(runId);
        if (!ctx.db.conn.open) return undefined;
        ctx.cli?.drained(runId);
        const stopped = st.ctl.signal.aborted || statusOf(runId) !== 'running';
        return st.again && !stopped ? driver.start(runId) : undefined;
      });
      return st.done;
    },
    abort(runId: string, reason: 'stop' | 'kill' | 'quit') {
      if (reason === 'stop') ports.egress?.end(runId);
      ports.retries?.abort?.(runId, reason);
      const st = runs.get(runId);
      if (!st) return;
      st.ctl.abort(reason);
      // A stop completed the message with the transition (S); the kill switch did not.
      finishMessage(st, 'stopped');
    },
    abortAll(reason: 'kill' | 'quit') {
      ctx.cli?.cancelHandoffs();
      ports.retries?.abortAll?.(reason);
      for (const runId of [...runs.keys()]) driver.abort(runId, reason);
    },
    driving: () => [...runs.keys()],
    /** Rows 16, 16a for a run no driver watched when it was steered (the wrapper calls it). */
    catchUp: (runId: string) => {
      if (!runs.has(runId)) catchUp(runId, false);
    },
    async quit() {
      const ids = [...runs.keys()];
      const pending = ids.map((id) => runs.get(id)?.done);
      ports.retries?.abortAll?.('quit');
      for (const runId of ids) {
        driver.abort(runId, 'quit');
        if (statusOf(runId) === 'running') transitions.apply(runId, 'quit', 'system');
      }
      await Promise.allSettled([...pending, ports.retries?.drained?.()]);
      await ctx.git?.drain();
    },
    close() {
      driver.abortAll('quit');
      watch.close();
      failures.close();
    },
  };
  return driver;
}
