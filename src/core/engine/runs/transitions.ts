import type { RunState } from '@koda/contracts/entities/session';
import type { Principal } from '@koda/contracts/principal';
import { invalidateProject } from '../project-activity';
import { KodaError, toIso } from '../../kernel';
import type { JsonValue, WriteTx } from '../../db';
import type { EngineCtx, EngineDomainEvent } from './context';
import type { RunEventName, RunTransitions, TransitionFacts, TransitionResult } from './ports';
import {
  NON_TERMINAL_SQL,
  TERMINAL,
  hasOpenRequest,
  hasOrWillHaveUnknownStep,
  requireRun,
  snapshotOf,
  type RunRow,
} from './rows';
import { COMMAND_EVENTS, decide, type Row, type Target } from './table';
import { countSlots, limitFull } from '../scheduler/slots';

/** Events whose rows return a waiting run to `running` only when a slot is free (rows 10, 12b+, 16+). */
const NEEDS_SLOT: ReadonlySet<RunEventName> = new Set<RunEventName>([
  'answered',
  'input_expired',
  'steer',
]);

/**
 * Applies §4.1 to a stored run: decides with the table, writes the `runs` row, appends
 * `run.state_changed` (L06 §3.4), records the persisted domain event (L18 §2.6), bumps
 * `conversation:<id>` and `agent:<id>`, and pokes the scheduler after commit. An attended run that
 * fails pauses its conversation's queue (`queue.paused`, §5.3 rule 4).
 */

/** The next run answers the same message: another member of the channel, whose turn it is (L19). */
function answeredNext(tx: WriteTx, row: RunRow): boolean {
  const next = tx.conn
    .prepare(
      `select input_message_id from runs where session_id = ? and queue_ord > ?
          and status in ${NON_TERMINAL_SQL} order by queue_ord limit 1`,
    )
    .pluck()
    .get(row.session_id, row.queue_ord);
  return row.input_message_id !== null && next === row.input_message_id;
}

/** The event of a move. A mirrored run uses it too (L06 §5.17). */
export function domainEventOf(
  from: RunState,
  target: Pick<Target, 'state'>,
): EngineDomainEvent | undefined {
  if (target.state === from) return undefined;
  switch (target.state) {
    case 'running':
      return from === 'queued' || from === 'held' ? 'run.started' : 'run.resumed';
    case 'held':
      return 'run.held';
    case 'waiting_approval':
    case 'waiting_input':
      return 'run.waiting';
    case 'paused':
      return 'run.paused';
    case 'completed':
      return 'run.completed';
    case 'failed':
      return 'run.failed';
    case 'cancelled':
      return 'run.cancelled';
    case 'interrupted':
      return 'run.interrupted';
    case 'queued':
      return from === 'held' || from === 'paused' || from === 'interrupted'
        ? 'run.resumed'
        : undefined;
    default:
      return undefined;
  }
}

/**
 * A quit (row 32) forecasts the next boot's resume policy (L06 §6.1 step 7: `safe`, kill switch
 * off, no unknown step, never recovered after a crash); boot recovery re-announces the run with
 * `autoResume: false` when the forecast does not hold then. Other rows say what the caller decided.
 */
function interruptedAutoResume(
  ctx: EngineCtx,
  tx: WriteTx,
  row: RunRow,
  rule: Row,
  facts: TransitionFacts,
): boolean {
  if (facts.autoResume !== undefined) return facts.autoResume;
  if (rule.id !== '32') return false;
  if ((ctx.settings.autoResume?.() ?? 'safe') !== 'safe') return false;
  if (ctx.killSwitch.isEngaged() || row.recovery_count !== 0) return false;
  return !hasOrWillHaveUnknownStep(tx, row.id);
}

const WAITS: Partial<Record<RunState, 'approval' | 'input'>> = {
  waiting_approval: 'approval',
  waiting_input: 'input',
};

/**
 * How many waits the run has had. Counted from its own log, so a restart neither repeats nor skips
 * a number; read after the transition was appended.
 */
function waitsOf(tx: WriteTx, runId: string): number {
  return tx.conn
    .prepare(
      `select count(*) from session_events where run_id = ? and type = 'run.state_changed'
          and payload ->> '$.to' in ('waiting_approval', 'waiting_input')
          and payload ->> '$.from' <> payload ->> '$.to'`,
    )
    .pluck()
    .get(runId) as number;
}

export function runPayload(
  tx: WriteTx,
  row: RunRow,
  target: { state: RunState; holdReason?: string | null; errorCode?: string },
  facts: TransitionFacts,
  autoResume: boolean,
) {
  const payload: Record<string, JsonValue> = {
    runId: row.id,
    sessionId: row.session_id,
    trigger: row.trigger,
    rootRunId: row.root_run_id,
  };
  if (row.parent_run_id) payload['parentRunId'] = row.parent_run_id;
  if (target.state === 'held' && target.holdReason) payload['reason'] = target.holdReason;
  // `run.waiting` names the wait that begins, `run.resumed` the one that ended.
  const waiting = WAITS[target.state];
  if (waiting || target.state === 'running' || target.state === 'queued') {
    const wait = waiting ?? WAITS[row.status];
    if (wait) payload['wait'] = wait;
    const waits = waitsOf(tx, row.id);
    if (waits > 0) payload['waitSeq'] = waits;
  }
  if (target.state === 'failed' && (target.errorCode ?? facts.errorCode)) {
    payload['error'] = target.errorCode ?? facts.errorCode ?? 'core.internal';
  }
  if (target.state === 'interrupted') payload['autoResume'] = autoResume;
  return payload;
}

export function writeTransition(
  ctx: EngineCtx,
  tx: WriteTx,
  row: RunRow,
  rule: Row,
  target: Target,
  principal: Principal,
  facts: TransitionFacts,
): void {
  const now = ctx.clock.now();
  const from = row.status;
  const terminal = TERMINAL.has(target.state);
  if (row.runtime !== 'native' && (terminal || rule.id === '14'))
    ctx.cli?.denial(tx, row.id, terminal);
  if (
    row.runtime !== 'native' &&
    (terminal || ['paused', 'interrupted', 'held'].includes(target.state))
  ) {
    ctx.cli?.leaving(tx, row.id, rule.id, target.holdReason);
  }
  if (ctx.git && (terminal || target.state === 'interrupted'))
    tx.afterCommit(() => ctx.git?.finish(row.id));
  if (terminal) {
    tx.afterCommit(() => ctx.attachments?.endTurn?.(row.id));
    tx.afterCommit(() => ctx.onFinished?.(row.id));
  }
  // Before the move, so that its event is the last one of the run, as with every other end.
  if (target.state === 'failed' && from !== 'failed')
    ctx.answerFailed(tx, row, {
      code: target.errorCode ?? facts.errorCode ?? 'core.internal',
      params: facts.errorParams,
    });
  const holdReason = target.state === 'held' ? (target.holdReason ?? row.hold_reason) : null;
  const holdUntil = target.state === 'held' ? (facts.holdUntil ?? null) : null;
  const resumeTo =
    target.resumeTo !== undefined
      ? target.resumeTo
      : target.state === 'paused'
        ? row.resume_to
        : null;
  const errorCode =
    target.errorCode ??
    (terminal || holdReason === 'runtime-unavailable'
      ? (facts.errorCode ?? null)
      : row.hold_reason === 'runtime-unavailable' || row.error_code === 'run.user_stopped'
        ? null
        : row.error_code);
  const errorParams =
    target.errorCode || facts.errorCode
      ? facts.errorParams
        ? JSON.stringify(facts.errorParams)
        : null
      : row.hold_reason === 'runtime-unavailable'
        ? null
        : row.error_params;
  tx.conn
    .prepare(
      `update runs set status = ?, hold_reason = ?, hold_until = ?, resume_to = ?,
         pause_requested = ?, error_code = ?, error_params = ?,
         started_at = case when ? = 'running' then coalesce(started_at, ?) else started_at end,
         boot_id = case when ? = 'running' then ? else boot_id end,
         ended_at = case when ? then ? else ended_at end,
         interrupted_at = case ? when 'interrupted' then ? when 'running' then null else interrupted_at end,
         held_since = case when ? = 'held' then coalesce(case when status = 'held' then held_since end, ?) else null end,
         recovery_count = recovery_count + ?, updated_at = ?
       where id = ?`,
    )
    .run(
      target.state,
      holdReason,
      holdUntil,
      resumeTo,
      (target.pauseRequested ?? (target.state === 'running' && row.pause_requested === 1)) ? 1 : 0,
      errorCode,
      errorParams,
      target.state,
      now,
      target.state,
      ctx.bootId,
      terminal ? 1 : 0,
      now,
      target.state,
      now,
      target.state,
      now,
      rule.id === '33' || rule.id === '36' ? 1 : 0,
      now,
      row.id,
    );
  if (target.state === 'cancelled') ctx.onCancelled?.(row.id, tx);
  // A run that cannot start says why, also to the desktop that has a copy of its session.
  const why = terminal || holdReason === 'runtime-unavailable';
  ctx.log.append(tx, row.session_id, {
    type: 'run.state_changed',
    principal,
    runId: row.id,
    payload: {
      runId: row.id,
      from,
      to: target.state,
      ...(holdReason ? { holdReason } : {}),
      ...(holdUntil !== null ? { holdUntil: toIso(holdUntil) } : {}),
      ...(errorCode && why ? { errorCode } : {}),
      ...(facts.errorParams && why ? { errorParams: facts.errorParams } : {}),
    },
  });
  const name = domainEventOf(from, target);
  if (name) {
    const autoResume =
      target.state === 'interrupted' && interruptedAutoResume(ctx, tx, row, rule, facts);
    ctx.record(tx, name, runPayload(tx, row, target, facts, autoResume), principal, {
      kind: 'run',
      id: row.id,
    });
  }
  if (target.state === 'failed' && row.unattended === 0 && !answeredNext(tx, row)) {
    const state = tx.conn
      .prepare('select queue_state from conversations where id = ?')
      .pluck()
      .get(row.conversation_id);
    if (state === 'open') {
      ctx.log.append(tx, row.session_id, {
        type: 'queue.paused',
        principal: 'system',
        payload: { afterRunId: row.id },
      });
    }
  }
  invalidateProject(ctx.feed, tx, row.conversation_id);
  ctx.touch(tx, row.conversation_id, row.agent_id);
  // The worker, its card and its request commit with the run (L19 §4).
  if (target.state !== from) ctx.channels()?.moved(tx, row, target.state);
  if (terminal || (from === 'running' && target.state !== 'running'))
    tx.afterCommit(() =>
      ctx.compactions?.endRun(row.session_id, row.id, target.state === 'cancelled'),
    );
  if (target.pauseRequested) tx.afterCommit(() => ctx.compactions?.pause(row.session_id));
  ctx.poke(tx);
  // Rows 9, 12b, 16: a waiting run an answer, an expiry or a steer returns to `running` may have
  // no driver any more (it left on a pause, or the Core restarted): start it. `start` is
  // idempotent for a run being driven (adv-m3 engine #2).
  if (target.state === 'running' && (from === 'waiting_approval' || from === 'waiting_input')) {
    tx.afterCommit(() => void ctx.driver()?.start(row.id));
  }
}

export function createRunTransitions(ctx: EngineCtx): RunTransitions {
  return {
    apply(runId, event, principal, facts = {}, tx) {
      return ctx.inTx(tx, (inner): TransitionResult => {
        const row = requireRun(inner, runId);
        // A single CLI turn can have several callbacks awaiting independent answers.
        const settles = event === 'answered' || event === 'input_expired';
        if (row.runtime !== 'native' && settles && hasOpenRequest(inner, runId))
          return { runId, from: row.status, to: row.status, row: null };
        // The state names the first of them. The last one settles it, whichever kind it is.
        if (row.runtime !== 'native' && settles && row.status === 'waiting_approval')
          event = 'answered';
        const env = { ...facts, killEngaged: ctx.killSwitch.isEngaged() };
        if (env.slotFree === undefined && NEEDS_SLOT.has(event) && row.status !== 'running') {
          const full = limitFull(ctx, countSlots(inner, row.id), row);
          env.slotFree = full === null;
          if (full && env.holdReason === undefined) env.holdReason = full;
        }
        const decision = decide(snapshotOf(inner, row), event, env);
        const command = COMMAND_EVENTS.has(event);
        if (decision.kind === 'none') {
          if (command) {
            throw new KodaError('run.invalid_transition', {
              params: { state: row.status, event },
            });
          }
          return { runId, from: row.status, to: row.status, row: null };
        }
        if (decision.kind === 'refuse') {
          if (command) throw new KodaError(decision.code, { params: { runId } });
          return { runId, from: row.status, to: row.status, row: null };
        }
        writeTransition(ctx, inner, row, decision.row, decision.target, principal, facts);
        return { runId, from: row.status, to: decision.target.state, row: decision.row.id };
      });
    },
  };
}

/** Applies `event` and requires a move (internal callers that already checked the guard). */
export function applyEvent(
  ctx: EngineCtx,
  transitions: RunTransitions,
  tx: WriteTx,
  runId: string,
  event: RunEventName,
  principal: Principal,
  facts: TransitionFacts = {},
): TransitionResult {
  return transitions.apply(runId, event, principal, facts, tx);
}
