import type { HoldReason } from '@koda/contracts/entities/session';
import type { CancelTimer } from '../../kernel';
import type { WriteTx } from '../../db';
import type { EngineCtx } from '../runs/context';
import type { RunTransitions, Scheduler } from '../runs/ports';
import { NON_TERMINAL_SQL, type RunRow } from '../runs/rows';
import { countSlots, limitFull, take, type Slots } from './slots';

/**
 * The dispatcher of L06 §5.4. Each pass looks at every session's queue head (lowest `queue_ord`
 * among non-terminal runs, §5.3 rule 1) and dispatches it when the per-agent, global and
 * per-connection limits all have a slot, or holds it with the reason of the limit that is full.
 * A held head whose blocking reason has gone is cleared (row 4) or re-held (row 5). A pass runs
 * after every run state change (`poke`) and every 5 s; nothing is dispatched while the kill switch
 * is engaged. An SSH host has a limit of its own (L24b §2.1).
 */

export const PASS_INTERVAL_MS = 5_000;
/** An unattended run waiting longer than this is ordered as attended (§5.4). */
export const UNATTENDED_AGING_MS = 10 * 60_000;

/** Hold reasons the scheduler itself re-evaluates on each pass (row 4/5 `clear`). */
const RECHECKED: ReadonlySet<string> = new Set<HoldReason>([
  'agent-busy',
  'worktree-busy',
  'task-limit',
  'channel-limit',
  'credentials',
  'storage',
  'offline',
  'runtime-unavailable',
  'agent-paused',
  'home',
]);

/** Session heads that may move, plus all budget holds (row 29 restores their queue position). */
function heads(tx: Pick<WriteTx, 'conn'>): RunRow[] {
  return tx.conn
    .prepare(
      `select r.* from runs r
         join sessions s on s.id = r.session_id
         join conversations c on c.id = r.conversation_id
        where r.status in ('queued', 'held') and s.sync_state is null
          and ((r.status = 'held' and r.hold_reason = 'budget')
           or (r.queue_ord = (select min(x.queue_ord) from runs x
                               where x.session_id = r.session_id and x.status in ${NON_TERMINAL_SQL})
           and (s.copy_state is null or s.copy_state <> 'copying')
           and (r.status = 'held' or c.queue_state = 'open')))`,
    )
    .all() as RunRow[];
}

export function orderHeads(rows: RunRow[], now: number): RunRow[] {
  const rank = (row: RunRow) =>
    row.unattended === 0 || now - row.queued_at > UNATTENDED_AGING_MS ? 0 : 1;
  return [...rows].sort((a, b) => rank(a) - rank(b) || a.queued_at - b.queued_at);
}

export function createScheduler(
  ctx: EngineCtx,
  transitions: RunTransitions,
  /** Runs before the pass of every 5 s. */
  upkeep?: () => void,
): Scheduler {
  let timer: CancelTimer | undefined;
  let pending: CancelTimer | undefined;
  let running = false;
  let again = false;

  const blocking = (row: RunRow, slots: Slots): HoldReason | null => {
    const run = {
      id: row.id,
      agentId: row.agent_id,
      providerConnectionId: row.provider_connection_id,
    };
    // Only row 29 can move a budget hold. Dispatch conditions apply on the next pass.
    if (row.status === 'held' && row.hold_reason === 'budget') {
      return ctx.holds?.blocking(run) === null ? null : 'budget';
    }
    if (ctx.agents.get(row.agent_id)?.state === 'paused') return 'agent-paused';
    return ctx.holds?.blocking(run) ?? ctx.cli?.blocking(row) ?? limitFull(ctx, slots, row);
  };

  /**
   * A held head this pass re-evaluates: a reason of `RECHECKED`, or `usage-limit` once its known
   * `hold_until` has passed (§4.2: the window reset; a null `hold_until` waits for the user, row
   * 30a; adv-m3 engine #5).
   */
  const rechecked = (row: RunRow, now: number) =>
    RECHECKED.has(row.hold_reason ?? '') ||
    // Row 29 (adv-m3 r2 N5): the probe says whether the budget still holds it (spend, local day).
    row.hold_reason === 'budget' ||
    (row.hold_reason === 'usage-limit' && row.hold_until !== null && row.hold_until <= now);

  /** The moves one pass makes: `dispatch` a queued head, or `clear` a held one whose reason changed. */
  const plan = (conn: Pick<WriteTx, 'conn'>) => {
    const slots = countSlots(conn);
    const moves: { row: RunRow; reason: HoldReason | null }[] = [];
    const now = ctx.clock.now();
    for (const row of orderHeads(heads(conn), now)) {
      if (ctx.compactions?.busy(row.session_id) || ctx.cli?.draining(row)) continue;
      if (ctx.channels()?.waits(row.id)) continue;
      if (row.status === 'held' && !rechecked(row, now)) continue;
      const reason = blocking(row, slots);
      if (row.status === 'held' && reason === row.hold_reason) continue;
      moves.push({ row, reason });
      // A budget hold clears to `queued` (row 29); the next pass dispatches it.
      if (reason === null && row.hold_reason !== 'budget') take(slots, row);
    }
    return moves;
  };

  const waiting = ctx.db.conn.prepare(
    "select 1 from runs where status in ('queued', 'held') limit 1",
  );

  const once = (): string[] => {
    // A closed Core (its database closed before `stop()` ran) has nothing left to dispatch.
    if (!ctx.db.conn.open) return [];
    if (ctx.killSwitch.isEngaged() || waiting.get() === undefined) return [];
    // Read first: a pass with nothing to move opens no write transaction (every 5 s, L06 §5.4).
    if (plan(ctx.db).length === 0) return [];
    const started: string[] = [];
    ctx.db.write((tx) => {
      for (const { row, reason } of plan(tx)) {
        const facts = reason ? { holdReason: reason } : {};
        const budget = row.status === 'held' && row.hold_reason === 'budget' && reason === null;
        transitions.apply(
          row.id,
          budget ? 'budget_clear' : row.status === 'held' ? 'clear' : 'dispatch',
          'system',
          facts,
          tx,
        );
        if (reason === null && !budget) started.push(row.id);
        // The run is `queued` again: this pass looks at the heads once more.
        if (budget) again = true;
      }
      tx.afterCommit(() => {
        for (const id of started) ctx.driver()?.start(id);
      });
    });
    return started;
  };

  const pass = (): string[] => {
    if (running) {
      again = true;
      return [];
    }
    running = true;
    try {
      const started = once();
      while (again) {
        again = false;
        started.push(...once());
      }
      return started;
    } finally {
      running = false;
    }
  };

  // After `stop()` (Core closing) a late poke from a commit arms nothing.
  let stopped = false;

  const poke = () => {
    if (stopped || pending) return;
    pending = ctx.clock.setTimer(0, () => {
      pending = undefined;
      pass();
    });
  };

  const tick = () => {
    timer = ctx.clock.setTimer(PASS_INTERVAL_MS, () => {
      timer = undefined;
      if (!ctx.db.conn.open) return;
      // First, because a pass that fails must not be the last one (R5769).
      tick();
      try {
        upkeep?.();
      } finally {
        pass();
      }
    });
  };

  return {
    pass,
    poke,
    start() {
      stopped = false;
      if (!timer) tick();
    },
    stop() {
      stopped = true;
      timer?.();
      timer = undefined;
      pending?.();
      pending = undefined;
    },
  };
}
