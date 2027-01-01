import { InstructionSourceSchema } from '@koda/contracts/entities/session';
import { PermissionModeSchema } from '@koda/contracts/entities/common';
import type { WriteTx } from '../../db';
import type { EngineCtx } from '../runs/context';
import { NON_TERMINAL_SQL, TERMINAL, readRun, type RunRow } from '../runs/rows';
import { PrincipalSchema } from '@koda/contracts/schemas/principal';
import type { RunProvenance, WorkRuns } from '../queue/ports';
import type { RequestRow, WorkerRow } from './ports';
import { FINAL_SQL, isFinal, requestById } from './worker-rows';

/** One request per user message: when it ends, and the lead's follow-up run (L19 §4.2, §5.2). */

export const followupKey = (requestId: string, round: number) => `followup:${requestId}:${round}`;

/** A refusal that goes away by itself: the request stays open and the next pass tries again. */
const LATER: ReadonlySet<string> = new Set(['guardrail.killed', 'conversation.busy', 'queue.full']);

/** What a run started by `caller` for its own request answers for. Never more than the caller. */
export function inherited(caller: RunRow): RunProvenance {
  return {
    trigger: 'channel',
    purpose: 'chat',
    principal: PrincipalSchema.parse(caller.initiating_principal),
    unattended: caller.unattended === 1,
    instructionSource: InstructionSourceSchema.parse(caller.instruction_source),
    modeCap: { mode: PermissionModeSchema.parse(caller.permission_mode), from: 'delegation' },
    chainDepth: caller.chain_depth,
    depth: caller.depth,
    parentRunId: null,
    rootRunId: null,
    retryOfRunId: null,
    taskId: caller.task_id,
    automationRunId: caller.automation_run_id,
    lenderRunId: null,
  };
}

export function createRequests(ctx: EngineCtx, work: WorkRuns) {
  const open = ctx.db.conn
    .prepare("select id from channel_requests where state = 'open' order by created_at")
    .pluck();
  const terminal = (tx: WriteTx, runId: string | null): boolean => {
    if (runId === null) return true;
    const run = readRun(tx, runId);
    return !run || TERMINAL.has(run.status);
  };

  const workersOf = (tx: Pick<WriteTx, 'conn'>, requestId: string) =>
    tx.conn
      .prepare(
        `select w.*, r.rowid as started_order from workers w join runs r on r.id = w.run_id
          where w.request_id = ? order by r.rowid`,
      )
      .all(requestId) as (WorkerRow & { started_order: number })[];

  const orderOf = (tx: Pick<WriteTx, 'conn'>, runId: string | null): number =>
    runId === null
      ? 0
      : ((tx.conn.prepare('select rowid from runs where id = ?').pluck().get(runId) as
          number | undefined) ?? 0);

  /** The results one follow-up run answers with: those that ended since the follow-up before it. */
  const resultsOf = (tx: Pick<WriteTx, 'conn'>, request: RequestRow, round: number) => {
    const runOf = tx.conn.prepare('select rowid from runs where start_key = ?').pluck();
    const after = (runOf.get(followupKey(request.id, round - 1)) as number | undefined) ?? 0;
    const until =
      (runOf.get(followupKey(request.id, round)) as number | undefined) ?? Number.MAX_SAFE_INTEGER;
    return workersOf(tx, request.id).filter(
      (w) => w.synthesize === 1 && w.started_order > after && w.started_order < until,
    );
  };

  const settle = (tx: WriteTx, id: string, state: 'settled' | 'cancelled') =>
    tx.conn
      .prepare(
        "update channel_requests set state = ?, settled_at = ? where id = ? and state = 'open'",
      )
      .run(state, ctx.clock.now(), id);

  /** Queues the follow-up of the round. `later`: refused for now. `none`: it can never start. */
  function followUp(
    tx: WriteTx,
    request: RequestRow,
    workers: WorkerRow[],
  ): 'queued' | 'later' | 'none' {
    const base = workers.map((w) => w.parent_run_id && readRun(tx, w.parent_run_id)).find(Boolean);
    const lead = tx.conn
      .prepare('select lead_agent_id from conversations where id = ? and deleted_at is null')
      .pluck()
      .get(request.conversation_id) as string | null | undefined;
    if (!base || !lead) return 'none';
    const round = request.followup_round + 1;
    const tainted = workers.some((w) => ctx.taint.state?.(w.session_id) === 'tainted');
    const result = work.start(tx, {
      ...inherited(base),
      parentRunId: base.root_run_id,
      rootRunId: base.root_run_id,
      agentId: lead,
      conversationId: request.conversation_id,
      session: 'active',
      taint: tainted ? ['worker'] : [],
      message: { author: { kind: 'system' }, blocks: [] },
      idempotencyKey: followupKey(request.id, round),
    });
    if (result.status === 'refused') return LATER.has(result.code) ? 'later' : 'none';
    tx.conn
      .prepare('update channel_requests set followup_run_id = ?, followup_round = ? where id = ?')
      .run(result.runId, round, request.id);
    return 'queued';
  }

  /** Called after every run or worker of the request changed: next round, or the end. */
  function evaluate(tx: WriteTx, requestId: string): void {
    const request = requestById(tx, requestId);
    if (!request || request.state !== 'open') return;
    const workers = workersOf(tx, requestId);
    const followed = terminal(tx, request.followup_run_id);
    const due = workers.filter((w) => w.synthesize === 1);
    if (followed && due.length > 0 && due.every(isFinal)) {
      const since = orderOf(tx, request.followup_run_id);
      const fresh = due.filter((w) => w.started_order > since);
      if (fresh.length > 0 && followUp(tx, request, fresh) !== 'none') return;
    }
    if (followed && terminal(tx, request.root_run_id) && workers.every(isFinal))
      settle(tx, requestId, 'settled');
  }

  return {
    evaluate,
    resultsOf,
    open(
      tx: WriteTx,
      input: {
        id: string;
        conversationId: string;
        mode: RequestRow['mode'];
        rootRunId: string | null;
      },
    ) {
      tx.conn
        .prepare(
          `insert into channel_requests (id, conversation_id, mode, root_run_id, created_at)
           values (?, ?, ?, ?, ?)`,
        )
        .run(input.id, input.conversationId, input.mode, input.rootRunId, ctx.clock.now());
    },
    cancel: (tx: WriteTx, id: string) => settle(tx, id, 'cancelled'),
    /** `runs.retry` of a run of an ended request opens it again with the new run. */
    reopen(tx: WriteTx, id: string, from: string, to: string) {
      tx.conn
        .prepare(
          `update channel_requests set state = 'open', settled_at = null,
             root_run_id = case when root_run_id = @from then @to else root_run_id end,
             followup_run_id = case when followup_run_id = @from then @to else followup_run_id end
           where id = @id`,
        )
        .run({ id, from, to });
    },
    /** The runs of a request that can still be stopped: its root, its follow-up and its workers. */
    liveRuns: (tx: WriteTx, request: RequestRow): string[] =>
      tx.conn
        .prepare(
          `select id from runs where status in ${NON_TERMINAL_SQL} and (id in (@root, @followup)
              or id in (select run_id from workers where request_id = @id and state not in ${FINAL_SQL}))
            order by depth desc, queue_ord desc`,
        )
        .pluck()
        .all({
          id: request.id,
          root: request.root_run_id,
          followup: request.followup_run_id,
        }) as string[],
    openRequests: () => open.all() as string[],
  };
}

export type Requests = ReturnType<typeof createRequests>;
