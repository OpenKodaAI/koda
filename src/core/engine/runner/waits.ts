import type { ApprovalDetails } from '@koda/contracts/entities/approval';
import { KodaError } from '../../kernel';
import type { EngineCtx } from '../runs/context';
import type { RunTransitions } from '../runs/ports';
import type { RunFacts } from './model-step';
import type { LimitVerdict, RunLimit, RunnerPorts } from './ports';
import type { RunWatch } from './watch';

/**
 * Where the run driver waits on a person (L06 rows 6a, 7, 9, 16, 28; L09 §5.11, §5.12, §5.13):
 * its own `limit` and `budget` approvals, the egress approvals after a step's calls, and the
 * answers a step's calls raised. It also reads what a fresh drive must apply (row 9's unused
 * `continue`, row 16's steer that nobody watched; adv-m3 engine #2, #6).
 */

/** A run being driven. */
export interface Driving {
  ctl: AbortController;
  /** The model step in flight (a steer cuts it, §5.5). */
  stepCtl: AbortController | null;
  messageId: string | null;
  steered: boolean;
  /** The run was started once more while this drive was still there. */
  again: boolean;
  done: Promise<void>;
}

const NO_DETAILS: ApprovalDetails = { rows: [], external: false, global: false };

export function createWaits(deps: {
  ctx: EngineCtx;
  transitions: RunTransitions;
  ports: RunnerPorts;
  watch: RunWatch;
  statusOf(runId: string): string;
  /** The run's open agent message, opened now when there is none. */
  messageFor(st: Driving, run: RunFacts): string;
}) {
  const { ctx, transitions, ports, watch, statusOf } = deps;
  const approvalAnswer = ctx.db.conn.prepare('select state, answer from approvals where id = ?');
  /** The run's own approval was answered with its grant (`continue`, `extend`). */
  const grantedBy = (approvalId: string) => {
    const row = approvalAnswer.get(approvalId) as
      { state: string; answer: string | null } | undefined;
    return row?.state === 'answered' && (row.answer === 'continue' || row.answer === 'extend');
  };
  /** The run's last `limit` approval, if answered `continue` and not yet used by a model step. */
  const lastLimit = ctx.db.conn.prepare(
    `select a.state, a.answer, a.subject_ref, e.seq from approvals a
       join session_events e on e.run_id = a.run_id and e.type = 'approval.requested'
                            and json_extract(e.payload, '$.approvalId') = a.id
      where a.run_id = ? and a.kind = 'limit' order by e.seq desc limit 1`,
  );
  const stepAfter = ctx.db.conn
    .prepare(
      "select 1 from session_events where run_id = ? and type = 'step.started' and seq > ? limit 1",
    )
    .pluck();
  const unusedContinue = (runId: string): RunLimit | null => {
    const last = lastLimit.get(runId) as
      { state: string; answer: string | null; subject_ref: string | null; seq: number } | undefined;
    if (last?.state !== 'answered' || last.answer !== 'continue') return null;
    if (stepAfter.get(runId, last.seq) !== undefined) return null;
    // Approvals predating persisted causes only granted steps on a fresh drive.
    const cause = last.subject_ref ?? 'steps';
    return cause === 'wall_time' || cause === 'steps' || cause === 'consecutive_failures'
      ? cause
      : null;
  };
  /** A request of the run opened before its last steer and still open (rows 16, 16a). */
  const openBeforeSteerRow = ctx.db.conn
    .prepare(
      `select 1 from session_events e
        where e.run_id = ? and e.seq < ?
          and ((e.type = 'approval.requested' and exists (select 1 from approvals a
                  where a.id = json_extract(e.payload, '$.approvalId') and a.state = 'pending'
                    and a.blocking = 1))
            or (e.type = 'input.requested' and exists (
                  select 1 from agent_inputs i
                    where i.id = json_extract(e.payload, '$.requestId') and i.state = 'pending'
                  union all
                  select 1 from secure_forms f
                    where f.id = json_extract(e.payload, '$.requestId') and f.run_id = e.run_id
                      and f.origin = 'agent' and f.state = 'pending')))
        limit 1`,
    )
    .pluck();

  /**
   * Raises the run's own approval and waits for its answer. `granted`: answered `continue` or
   * `extend`; `denied`: back in `running` without that answer (a steer superseded it, row 16:
   * "superseded = deny"); `left`: the run left `running` (stop, pause, hold, quit).
   */
  async function park(
    st: Driving,
    run: RunFacts,
    subject: RunLimit | 'budget',
  ): Promise<'granted' | 'denied' | 'left'> {
    const kind = subject === 'budget' ? 'budget' : 'limit';
    const event = kind === 'budget' ? 'budget_run' : 'limit_reached';
    const limit = subject === 'budget' ? null : subject;
    const messageId = deps.messageFor(st, run);
    const approvalId = ctx.db.write((tx) => {
      const raised = ports.approvals.raise(
        { kind, limit, runId: run.runId, details: NO_DETAILS, messageId },
        tx,
      );
      transitions.apply(run.runId, event, 'system', {}, tx);
      return raised.approvalId;
    });
    ports.limits.leaveRunning(run.runId);
    const state = await watch.settled(run.runId, st.ctl.signal);
    if (state !== 'running') return 'left';
    ports.limits.enterRunning(run.runId);
    return grantedBy(approvalId) ? 'granted' : 'denied';
  }

  /**
   * L09 §5.11: after a step's calls, one `egress` approval per host the run's commands were
   * refused; the run waits for the answers (allow lets the run reach the host from then on).
   */
  async function askEgress(st: Driving, run: RunFacts): Promise<boolean> {
    const { egress } = ports;
    if (!egress) return true;
    while (statusOf(run.runId) === 'running' && !st.ctl.signal.aborted) {
      const request = egress.next(run.runId);
      if (!request) return true;
      const messageId = deps.messageFor(st, run);
      ctx.db.write((tx) => {
        ports.approvals.raiseEgress({ runId: run.runId, request, messageId }, tx);
        transitions.apply(run.runId, 'approval_requested', 'system', {}, tx);
        tx.afterCommit(() => egress.asked(run.runId, request));
      });
      if (!(await awaitAnswers(st, run))) return false;
    }
    return false;
  }

  /** The run left `running` during its calls (row 6a): wait for the answer; true to go on. */
  async function awaitAnswers(st: Driving, run: RunFacts): Promise<boolean> {
    if (statusOf(run.runId) !== 'waiting_approval') return true;
    ports.limits.leaveRunning(run.runId);
    const state = await watch.settled(run.runId, st.ctl.signal);
    if (state !== 'running') return false;
    await ports.retries?.settled?.(run.runId);
    ports.limits.enterRunning(run.runId);
    return true;
  }

  /**
   * A's limits before a step (the run may wait on a `limit` approval): `go`, `again` (a steer
   * superseded the approval: no grant, the limit is evaluated again at the next step, row 16) or
   * `stop` (the run left `running`).
   */
  async function limitsAllow(
    st: Driving,
    run: RunFacts,
    verdict: LimitVerdict,
  ): Promise<'go' | 'again' | 'stop'> {
    if (verdict.kind === 'ok' || verdict.kind === 'repeated_call') return 'go';
    if (verdict.kind === 'loop_detected') {
      throw new KodaError('limit.reached', { params: { limit: 'loop_detected' } });
    }
    const parked = await park(st, run, verdict.limit);
    if (parked === 'granted') ports.limits.continued(run.runId, verdict.limit);
    return parked === 'granted' ? 'go' : parked === 'denied' ? 'again' : 'stop';
  }

  return {
    park,
    askEgress,
    awaitAnswers,
    limitsAllow,
    unusedContinue,
    openBeforeSteer: (runId: string, steerSeq: number) =>
      openBeforeSteerRow.get(runId, steerSeq) !== undefined,
  };
}
