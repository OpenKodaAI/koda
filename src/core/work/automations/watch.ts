import type { AutomationsCtx } from './context';
import { settle, summaryOf, type Outcome } from './finish';
import type { RunFacts } from './ports';
import { patchRun, readAutomation, readRunRow, type RunRow } from './rows';

/** Follows the L06 run of each automation run: its end, its running time and its holds (L18 §4.2). */

const NO_UPDATE = '[[no-update]]';
const TICK = 30_000;
const APPROVAL_STALL = 30 * 60_000;
/** A running run is looked at every 30 s, so a longer gap is a sleep or a moved clock. */
const ASLEEP = TICK + 120_000;
const STALL = 24 * 3_600_000;

interface Meter {
  ms: number;
  at: number;
  running: boolean;
}

function stalled({ status, holdReason, since }: RunFacts, now: number): boolean {
  if (status !== 'held' && status !== 'paused' && status !== 'interrupted') return false;
  const limit = status === 'held' && holdReason === 'approval-expired' ? APPROVAL_STALL : STALL;
  return now - since >= limit;
}

export function createWatcher(ctx: AutomationsCtx) {
  const meters = new Map<string, Meter>();
  let cancelTimer: (() => void) | undefined;
  let stopped = true;

  function outcomeOf(run: RunRow, facts: RunFacts | undefined): Outcome | null {
    if (!facts || run.run_id === null) return { status: 'cancelled' };
    switch (facts.status) {
      case 'completed': {
        const final = ctx.engine.final(run.run_id);
        const text = final?.text.trimStart() ?? '';
        if (!text.startsWith(NO_UPDATE)) return { status: 'success', final };
        const summary = summaryOf(text.slice(NO_UPDATE.length));
        return { status: 'skipped', reason: 'no-update', summary };
      }
      case 'failed':
        return { status: 'failed', ...(facts.error ?? { code: 'core.internal' }) };
      case 'cancelled':
        return { status: 'cancelled' };
      default:
        return null;
    }
  }

  /** Only time spent running counts. A wait for the user is not the automation's. */
  function measure(run: RunRow, running: boolean): number {
    const now = ctx.clock.now();
    const meter = meters.get(run.id) ?? { ms: run.active_seconds * 1000, at: now, running: false };
    const passed = now - meter.at;
    if (meter.running && passed > 0 && passed <= ASLEEP) meter.ms += passed;
    meters.set(run.id, { ms: meter.ms, at: now, running });
    return meter.ms;
  }

  /** Milliseconds until it has to be looked at again; null when it ended. */
  function check(run: RunRow): number | null {
    const facts = run.run_id === null ? undefined : ctx.engine.facts(run.run_id);
    const active = measure(run, facts?.status === 'running');
    const end = { tainted: facts?.tainted ?? false, activeSeconds: Math.floor(active / 1000) };
    const outcome = outcomeOf(run, facts);
    if (outcome) {
      meters.delete(run.id);
      settle(ctx, run.id, outcome, end);
      return null;
    }
    const automation = readAutomation(ctx.db.conn, run.automation_id);
    const agent = automation?.agent_id ? ctx.agents.get(automation.agent_id) : undefined;
    const seconds = Math.min(
      automation?.max_run_seconds ?? Infinity,
      agent?.maxRunSeconds ?? Infinity,
      ctx.settings.unattendedSeconds(),
    );
    const left = seconds * 1000 - active;
    const code =
      left <= 0
        ? 'automation.timeout'
        : facts && stalled(facts, ctx.clock.now())
          ? 'automation.stalled'
          : null;
    if (code) {
      meters.delete(run.id);
      settle(ctx, run.id, { status: 'failed', code }, end, (tx) => {
        if (run.run_id !== null) ctx.engine.stop(run.run_id, 'system', tx);
      });
      return null;
    }
    if (end.activeSeconds !== run.active_seconds)
      ctx.db.write((tx) => patchRun(tx.conn, run.id, { active_seconds: end.activeSeconds }));
    return facts?.status === 'running' ? Math.min(TICK, Math.max(1_000, left)) : TICK;
  }

  function checkSafely(run: RunRow): number | null {
    try {
      return check(run);
    } catch (error) {
      ctx.logger.warn('automation run could not be settled', {
        runId: run.id,
        error: error instanceof Error ? error.name : 'unknown',
      });
      return TICK;
    }
  }

  function tick(): void {
    cancelTimer?.();
    cancelTimer = undefined;
    if (stopped) return;
    const rows = ctx.db.conn
      .prepare<[], RunRow>("select * from automation_runs where status = 'running'")
      .all();
    const waits = rows.map(checkSafely).filter((wait) => wait !== null);
    if (waits.length > 0 && !stopped) cancelTimer = ctx.clock.setTimer(Math.min(...waits), tick);
  }

  return {
    /** Also the boot step: runs that ended while nobody listened are settled here. */
    start() {
      stopped = false;
      tick();
    },
    stop() {
      stopped = true;
      cancelTimer?.();
      cancelTimer = undefined;
      meters.clear();
    },
    tick,
    /** An L06 run changed state. */
    changed(runId: string) {
      if (stopped) return;
      const id = ctx.db.conn
        .prepare("select id from automation_runs where run_id = ? and status = 'running'")
        .pluck()
        .get(runId) as string | undefined;
      const run = id === undefined ? undefined : readRunRow(ctx.db.conn, id);
      if (!run) return;
      checkSafely(run);
      if (!cancelTimer) cancelTimer = ctx.clock.setTimer(TICK, tick);
    },
  };
}

export type Watcher = ReturnType<typeof createWatcher>;
