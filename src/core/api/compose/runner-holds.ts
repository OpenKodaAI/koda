import type { HoldReason } from '@koda/contracts/entities/session';
import type { EngineRuns } from '../../engine';
import type { Providers } from '../../providers';
import type { Storage } from '../../storage';
import type { M3Area } from './m3';
import type { Late } from './late';
import type { Kernel } from './types';

/**
 * The hold conditions of L06 §4.2 that other modules own, wired onto S (adv-m3 engine #5, r2 N4):
 *
 * - the `HoldProbe` the scheduler reads at dispatch and on every pass: L02's disk state
 *   `critical` → `storage`; a missing, rejected or locked credential without an authorised
 *   replacement → `credentials` (a local server's credential has no secret and needs no vault);
 * - a condition hold (`offline`, `storage`, `credentials`) whose condition the probe above cannot
 *   see keeps its run held for a dwell that doubles with each hold of the same reason since the
 *   run's last completed model step (`holdDwell`), so a condition that persists never loops.
 *   Past its dwell an `offline` run is not dispatched to find out: the provider is probed (its
 *   model list, no ledger row, nothing written) and the hold clears only once it answers; a
 *   failed probe waits another, longer dwell. When the way out has just come back (`returnedAt`:
 *   the network of this computer, or on a host its desktop), it is asked at once and then often;
 * - row 29: after every committed `budget.changed` (a limit raised, a budget disabled, the period
 *   rollover), each `held(budget)` run whose agent-day and workspace-month budgets no longer hold
 *   it returns to `queued` in place;
 * - row 27's `hold_until` when the provider sent no reset hint: L04 `limitResetAt` of the run's
 *   last chat credential, or its active credential before the first call.
 */

/** §4.2: the first dwell of a condition hold, by reason; each repeat doubles it. */
export const HOLD_DWELL_MS: Readonly<Record<string, number>> = {
  offline: 60_000,
  storage: 30_000,
  credentials: 30_000,
};
/** The longest dwell between two attempts (or probes) of a condition hold. */
export const MAX_HOLD_DWELL_MS = 30 * 60_000;
/** §4.2 "a probe succeeds (every 60 s)": the first `offline` probe. */
export const OFFLINE_RETRY_MS = HOLD_DWELL_MS['offline'] ?? 60_000;

/** For so long after the way out came back, an `offline` hold asks again this often (R5716). */
export const RETURN_MS = 60_000;
export const RETURN_ASK_MS = 5_000;

/** The dwell before the `n`th attempt (1-based) of a condition hold. */
export function holdDwell(reason: string, n: number): number {
  const base = HOLD_DWELL_MS[reason] ?? 0;
  return Math.min(base * 2 ** Math.max(0, Math.min(n - 1, 20)), MAX_HOLD_DWELL_MS);
}

interface BudgetRunRow {
  id: string;
  agent_id: string;
  model_id: string;
  root_run_id: string | null;
}

/** Runs whose condition-hold backoff is remembered (oldest dropped). */
const MAX_TRACKED = 1_024;

export interface RunHolds {
  usageReset: { resetAt(runId: string): number | null };
  credentialTested(runId: string, heldSince: number): void;
  /** The host of the run is away. Only its return ends this hold, so no provider is asked. */
  heldByHost(runId: string): void;
  close(): void;
}

export function wireRunHolds(
  k: Pick<Kernel, 'db' | 'clock' | 'logger'>,
  deps: {
    m3: M3Area;
    engineRuns: EngineRuns;
    storage: Pick<Storage, 'diskGuard'>;
    providers: Late<Providers>;
    /** The run's provider answers (reachable); never dispatches the run, writes nothing. */
    reachable(runId: string): Promise<boolean>;
    activeCredential(runId: string): string | null;
    vaultLocked(): boolean;
    /** When the network of this computer, or on a host its desktop, came back. */
    returnedAt?(): number | undefined;
    /** The SSH host that the run works on cannot be reached now. */
    hostAway(runId: string): boolean;
    /** On a host: whether a run still waits for its desktop (L06 row 31b). */
    waitsForHome?(runId: string, heldSince: number): boolean;
  },
): RunHolds {
  const held = k.db.conn.prepare('select status, hold_reason, held_since from runs where id = ?');
  const charged = k.db.conn
    .prepare(
      "select credential_id from usage_events where run_id = ? and purpose = 'chat' order by rowid desc limit 1",
    )
    .pluck();

  /** A run's condition-hold backoff: the attempt number and the next probe or attempt time. */
  interface Backoff {
    reason: string;
    heldSince: number;
    attempt: number;
    nextAt: number;
    /** When it was held, or was asked for the last time. */
    lastAt: number;
    probe: 'idle' | 'probing' | 'answered';
  }
  const backoff = new Map<string, Backoff>();
  const modelStepSince = k.db.conn
    .prepare(
      `select 1 from steps where run_id = ? and kind = 'model' and status = 'done'
          and ended_at >= ? limit 1`,
    )
    .pluck();
  /** The run's backoff for its current hold; a new hold of the same reason is the next attempt. */
  const track = (runId: string, reason: string, heldSince: number): Backoff => {
    const known = backoff.get(runId);
    if (known && known.reason === reason && known.heldSince === heldSince) return known;
    const again =
      known !== undefined &&
      known.reason === reason &&
      modelStepSince.get(runId, known.heldSince) === undefined;
    const attempt = again ? known.attempt + 1 : 1;
    const next: Backoff = {
      reason,
      heldSince,
      attempt,
      nextAt: heldSince + holdDwell(reason, attempt),
      lastAt: heldSince,
      probe: 'idle',
    };
    backoff.delete(runId);
    backoff.set(runId, next);
    while (backoff.size > MAX_TRACKED) {
      const oldest = backoff.keys().next();
      if (oldest.done) break;
      backoff.delete(oldest.value);
    }
    return next;
  };
  /** The model server of a desktop answers a moment after the desktop itself, so once is not enough. */
  const returned = (now: number): boolean => {
    const at = deps.returnedAt?.();
    return at !== undefined && now - at < RETURN_MS;
  };
  const due = (entry: Backoff, now: number): boolean =>
    now >= entry.nextAt ||
    (entry.reason === 'offline' && returned(now) && now - entry.lastAt >= RETURN_ASK_MS);
  /** An `offline` run past its dwell: probe the provider; clear only once it answers. */
  const probeOffline = (runId: string, entry: Backoff): HoldReason | null => {
    if (entry.probe === 'answered') return null;
    if (entry.probe === 'probing') return 'offline';
    entry.probe = 'probing';
    const settled = (ok: boolean) => {
      if (backoff.get(runId) !== entry) return;
      if (ok) {
        entry.probe = 'answered';
        deps.engineRuns.scheduler.poke();
        return;
      }
      const now = k.clock.now();
      if (!returned(now)) entry.attempt += 1;
      entry.lastAt = now;
      entry.nextAt = now + holdDwell('offline', entry.attempt);
      entry.probe = 'idle';
    };
    void deps.reachable(runId).then(settled, () => settled(false));
    return 'offline';
  };

  function visibleCondition(runId: string): HoldReason | null {
    if (deps.storage.diskGuard.state() === 'critical') return 'storage';
    if (deps.activeCredential(runId) === null) return 'credentials';
    return deps.hostAway(runId) ? 'offline' : null;
  }
  const byHost = (entry: Backoff) => {
    entry.nextAt = 0;
    entry.probe = 'answered';
  };

  // A local model may need no vault, yet a tool on this same turn did.
  const lockedCall = k.db.conn.prepare(
    "select 1 from tool_calls where run_id=? and error_code='vault.locked' and ended_at>=? limit 1",
  );
  function recheck(runId: string, reason: string, heldSince: number): HoldReason | null {
    if (reason === 'credentials' && lockedCall.get(runId, heldSince))
      return deps.vaultLocked() ? 'credentials' : null;
    const entry = track(runId, reason, heldSince);
    if (!due(entry, k.clock.now())) return reason as HoldReason;
    return reason === 'offline' ? probeOffline(runId, entry) : null;
  }

  deps.engineRuns.attachHolds({
    blocking(run): HoldReason | null {
      const row = held.get(run.id) as
        { status: string; hold_reason: string | null; held_since: number | null } | undefined;
      const reason = row?.hold_reason ?? '';
      if (row?.status === 'held' && reason === 'budget') return budgetHolds(run.id, row.held_since);
      if (row?.status === 'held' && reason === 'home')
        // A host that started again has no key for the run until its desktop brings one.
        return deps.waitsForHome?.(run.id, row.held_since ?? 0) ? 'home' : visibleCondition(run.id);
      const observed = visibleCondition(run.id);
      if (observed) {
        // A positive probe gives us a real recovery signal. Dwell is for unobservable failures.
        const entry = track(run.id, observed, row?.held_since ?? k.clock.now());
        if (observed === 'offline') byHost(entry);
        else entry.nextAt = 0;
        return observed;
      }
      if (row?.status !== 'held' || row.held_since === null || !(reason in HOLD_DWELL_MS)) {
        return null;
      }
      return recheck(run.id, reason, row.held_since);
    },
  });

  const budgetFacts = k.db.conn.prepare(
    'select id, agent_id, model_id, root_run_id from runs where id = ?',
  );
  const overLimit = (row: BudgetRunRow) =>
    deps.m3.safety.budgets.overLimit({
      agentId: row.agent_id,
      modelId: row.model_id,
      rootRunId: row.root_run_id ?? row.id,
    });
  /**
   * Row 29 on every scheduler pass and at boot (adv-m3 r2 N5): a `held(budget)` run stays held
   * while its spend is at or over a period limit, and, within the day it was held on, until a
   * `budget.changed` (below). Once the local day differs from that day the period has rolled over,
   * whether or not a timer saw midnight (a Core asleep or not running then), and the hold clears.
   */
  function budgetHolds(runId: string, heldSince: number | null): HoldReason | null {
    const row = budgetFacts.get(runId) as BudgetRunRow | undefined;
    if (!row || overLimit(row)) return 'budget';
    const budgets = deps.m3.safety.budgets;
    if (heldSince !== null && budgets.dayOf(heldSince) === budgets.dayOf(k.clock.now())) {
      return 'budget';
    }
    return null;
  }

  const heldOnBudget = k.db.conn.prepare(
    `select id, agent_id, model_id, root_run_id from runs
      where status = 'held' and hold_reason = 'budget'
        and id not in (select run_id from host_runs)`,
  );
  const offBudget = deps.m3.safety.budgets.onChanged((change) => {
    if (!k.db.conn.open || change.scope === 'run') return;
    const rows = heldOnBudget.all() as BudgetRunRow[];
    if (rows.length === 0) return;
    k.db.write((tx) => {
      for (const row of rows) {
        // The spend against the limit itself (adv-m3 r2 N5): a run still at or over a period
        // limit stays held. One under it returns; if its next call's projection still crosses,
        // row 28a holds it again (once per change, never in a loop).
        if (!change.affectsHold(row.agent_id, row.root_run_id ?? row.id) || overLimit(row))
          continue;
        deps.engineRuns.transitions.apply(row.id, 'budget_clear', 'system', {}, tx);
      }
    });
  });

  return {
    usageReset: {
      resetAt(runId) {
        const billed = charged.get(runId) as string | null | undefined;
        const credential = billed ?? deps.activeCredential(runId);
        if (credential === null || !deps.providers.isSet()) return null;
        return deps.providers.get().selection.limitResetAt(credential);
      },
    },
    credentialTested(runId, heldSince) {
      track(runId, 'credentials', heldSince).nextAt = k.clock.now();
      deps.engineRuns.scheduler.poke();
    },
    heldByHost(runId) {
      const row = held.get(runId) as { held_since: number | null } | undefined;
      if (row?.held_since) byHost(track(runId, 'offline', row.held_since));
    },
    close() {
      backoff.clear();
      offBudget();
      deps.engineRuns.attachHolds(undefined);
    },
  };
}
