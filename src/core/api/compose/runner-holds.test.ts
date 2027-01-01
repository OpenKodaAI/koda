import { afterEach, describe, expect, it, vi } from 'vitest';
import type { EngineRuns, HoldProbe } from '../../engine';
import { migratedTestDb, type MigratedTestDb } from '../../db/testing';
import type { Providers } from '../../providers';
import { late } from './late';
import type { M3Area } from './m3';
import { wireRunHolds, type RunHolds } from './runner-holds';

/**
 * Row 29's evaluation (adv-m3 r2 N5): the probe the scheduler reads on every pass (and so at boot,
 * its first pass) holds a `held(budget)` run against the spend itself and the local day it was
 * held on, never only by a midnight timer that a sleeping or stopped Core misses. S's side (the
 * pass re-evaluating `budget`, row 29 to `queued`) is tested with the scheduler.
 */

const DAY = 24 * 60 * 60_000;
const RUN = 'run_held_budget';
let t: MigratedTestDb | undefined;
let holds: RunHolds | undefined;
afterEach(() => {
  holds?.close();
  t?.close();
  t = undefined;
});

function setup(reachable = () => Promise.resolve(true)) {
  const db = migratedTestDb();
  t = db;
  db.db.conn.pragma('foreign_keys = OFF');
  db.db.conn
    .prepare(
      `insert into runs (id, session_id, conversation_id, agent_id, trigger, initiating_principal,
         queue_ord, runtime, model_id, provider_connection_id, effort, permission_mode,
         root_run_id, status, hold_reason, held_since, queued_at, updated_at)
       values (?, 'ses_1', 'cnv_1', 'agt_1', 'user', 'local-desktop', 1, 'native', 'prv_1:m',
         'prv_1', 'medium', 'ask', ?, 'held', 'budget', ?, 0, 0)`,
    )
    .run(RUN, RUN, db.clock.now());
  type Listener = Parameters<M3Area['safety']['budgets']['onChanged']>[0];
  const budget = { over: false, listeners: [] as Listener[] };
  const poke = vi.fn();
  const cleared: string[] = [];
  let probe: HoldProbe | undefined;
  const condition = { critical: false, ready: true, away: false };
  const way: { back?: number } = {};
  holds = wireRunHolds(db, {
    m3: {
      safety: {
        budgets: {
          overLimit: () => budget.over,
          dayOf: (at: number) => new Date(at).toISOString().slice(0, 10),
          onChanged(listener: Listener) {
            budget.listeners.push(listener);
            return () => undefined;
          },
        },
      },
    } as unknown as M3Area,
    engineRuns: {
      attachHolds: (next: HoldProbe | undefined) => {
        probe = next;
      },
      transitions: { apply: (runId: string, event: string) => cleared.push(`${runId}:${event}`) },
      scheduler: { poke },
    } as unknown as EngineRuns,
    vaultLocked: () => false,
    hostAway: () => condition.away,
    returnedAt: () => way.back,
    activeCredential: () => (condition.ready ? 'active' : null),
    storage: { diskGuard: { state: () => (condition.critical ? 'critical' : 'ok') } },
    providers: late<Providers>('providers'),
    reachable,
  });
  const blocking = () =>
    probe?.blocking({ id: RUN, agentId: 'agt_1', providerConnectionId: 'prv_1' });
  const changed = () => {
    for (const listener of budget.listeners) {
      listener({ budgetId: 'bud_1', scope: 'agent-day', affectsHold: () => true });
    }
  };
  const heldByHost = () => holds?.heldByHost(RUN);
  const seen = { blocking, changed, cleared, poke, heldByHost };
  return { db: db.db, clock: db.clock, condition, way, budget, ...seen };
}

describe('held(budget) re-evaluation (L06 row 29, adv-m3 r2 N5)', () => {
  it('holds through the day it was held on; a pass on a later day clears it, with no timer at midnight', () => {
    const s = setup();
    s.clock.advance(60 * 60_000);
    expect(s.blocking()).toBe('budget');
    // The machine slept through midnight, or the Core was not running then: no timer fired.
    s.clock.set(s.clock.now() + DAY);
    expect(s.blocking()).toBeNull();
  });

  it('a run still at or over a period limit stays held on a later day', () => {
    const s = setup();
    s.budget.over = true;
    s.clock.set(s.clock.now() + DAY);
    expect(s.blocking()).toBe('budget');
  });

  it('budget.changed returns a run under its limits, never one still over them', () => {
    const s = setup();
    s.budget.over = true;
    s.changed();
    expect(s.cleared).toEqual([]);
    s.budget.over = false;
    s.changed();
    expect(s.cleared).toEqual([`${RUN}:budget_clear`]);
  });
});

it.each(['credentials', 'storage'])(
  'L06 §4.2: a visible %s block clears on recovery, an invisible one dwells',
  (reason) => {
    const s = setup();
    s.db.conn.prepare('update runs set hold_reason = ? where id = ?').run(reason, RUN);
    s.condition.ready = reason !== 'credentials';
    s.condition.critical = reason === 'storage';
    expect(s.blocking()).toBe(reason);
    s.condition.ready = true;
    s.condition.critical = false;
    s.clock.advance(1);
    expect(s.blocking()).toBeNull();
    s.db.conn.prepare('update runs set held_since = ? where id = ?').run(s.clock.now(), RUN);
    expect(s.blocking()).toBe(reason);
  },
);

describe('offline probes (L06 §4.2, adv-m3 r2 N4)', () => {
  it.each([true, false])(
    'L24b AC 10: only the return of its host ends the hold of a run (seen by a pass first: %s)',
    (seen) => {
      const reach = vi.fn<() => Promise<boolean>>().mockResolvedValue(true);
      const s = setup(reach);
      s.db.conn.prepare("update runs set hold_reason = 'offline' where id = ?").run(RUN);
      s.condition.away = true;
      // The call that needed the host held the run, before any pass looked at it.
      if (!seen) s.heldByHost();
      else expect(s.blocking()).toBe('offline');
      s.condition.away = false;
      expect(s.blocking()).toBeNull();
      expect(reach).not.toHaveBeenCalled();
    },
  );

  it('a rejected probe doubles the dwell and never dispatches before a successful reply', async () => {
    const reach = vi
      .fn<() => Promise<boolean>>()
      .mockRejectedValueOnce(new Error('offline'))
      .mockResolvedValue(true);
    const s = setup(reach);
    s.db.conn.prepare("update runs set hold_reason = 'offline' where id = ?").run(RUN);
    s.clock.advance(60_000);
    expect(s.blocking()).toBe('offline');
    expect(s.blocking()).toBe('offline');
    expect(reach).toHaveBeenCalledTimes(1);
    await Promise.resolve();
    s.clock.advance(119_999);
    expect(s.blocking()).toBe('offline');
    expect(reach).toHaveBeenCalledTimes(1);
    expect(s.poke).not.toHaveBeenCalled();
    s.clock.advance(1);
    expect(s.blocking()).toBe('offline');
    await Promise.resolve();
    expect(s.poke).toHaveBeenCalledOnce();
    expect(s.blocking()).toBeNull();
  });

  it('asks at once when the way out comes back, and often until the server behind it is there', async () => {
    const reach = vi.fn<() => Promise<boolean>>().mockResolvedValue(false);
    const s = setup(reach);
    s.db.conn.prepare("update runs set hold_reason = 'offline' where id = ?").run(RUN);
    const pass = async (after: number) => {
      s.clock.advance(after);
      const found = s.blocking();
      await Promise.resolve();
      return found;
    };
    // Away for a night: the next question was half an hour off.
    for (const minutes of [1, 2, 4, 8, 16, 30]) await pass(minutes * 60_000);
    expect(reach).toHaveBeenCalledTimes(6);
    await pass(60_000);
    expect(reach).toHaveBeenCalledTimes(6);

    s.way.back = s.clock.now();
    expect(await pass(1)).toBe('offline');
    expect(reach).toHaveBeenCalledTimes(7);
    await pass(4_998);
    expect(reach).toHaveBeenCalledTimes(7);
    reach.mockResolvedValue(true);
    expect(await pass(2)).toBe('offline');
    expect(reach).toHaveBeenCalledTimes(8);
    expect(s.blocking()).toBeNull();
  });

  it('goes back to the dwell when nobody answers for a minute after the way out came back', async () => {
    const reach = vi.fn<() => Promise<boolean>>().mockResolvedValue(false);
    const s = setup(reach);
    s.db.conn.prepare("update runs set hold_reason = 'offline' where id = ?").run(RUN);
    s.way.back = s.clock.now();
    for (let at = 5; at <= 120; at += 5) {
      s.clock.advance(5_000);
      s.blocking();
      await Promise.resolve();
    }
    // Every 5 s in the first minute, once a minute later, and then after two.
    expect(reach).toHaveBeenCalledTimes(12);
    s.clock.advance(110_000);
    s.blocking();
    expect(reach).toHaveBeenCalledTimes(12);
    s.clock.advance(5_000);
    s.blocking();
    expect(reach).toHaveBeenCalledTimes(13);
  });

  it('ignores a late response after the runner has closed', async () => {
    const s = setup();
    s.db.conn.prepare("update runs set hold_reason = 'offline' where id = ?").run(RUN);
    s.clock.advance(60_000);
    expect(s.blocking()).toBe('offline');
    holds?.close();
    holds = undefined;
    await Promise.resolve();
    expect(s.poke).not.toHaveBeenCalled();
  });
});
