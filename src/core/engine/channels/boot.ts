import type { Principal } from '@koda/contracts/principal';
import type { RunState } from '@koda/contracts/entities/session';
import type { WriteTx } from '../../db';
import type { EngineCtx } from '../runs/context';
import { TERMINAL, readRun } from '../runs/rows';
import type { Controls } from './controls';
import type { WorkerRow } from './ports';
import type { Requests } from './requests';
import { FINAL_SQL } from './worker-rows';

/** Reading workers and requests again from the runs (L19 §6), and what only time decides. */

const QUEUED_MAX_MS = 24 * 3_600_000;

export function createUpkeep(d: {
  ctx: EngineCtx;
  requests: Requests;
  controls: Controls;
  follow(tx: WriteTx, runId: string, to: RunState): void;
}) {
  const { ctx, requests } = d;
  const open = () =>
    ctx.db.conn
      .prepare(`select * from workers where state not in ${FINAL_SQL}`)
      .all() as WorkerRow[];

  // Asked every 5 s for as long as Koda runs, so they are compiled once and read their own index.
  const late = ctx.db.conn.prepare(
    `select w.* from workers w join runs r on r.id = w.run_id
      where w.state = 'queued' and r.queued_at < ? and w.origin <> 'mention'`,
  );

  const settle = () => {
    for (const id of requests.openRequests()) ctx.db.write((tx) => requests.evaluate(tx, id));
  };

  return {
    /** Boot, after the runs were recovered. */
    recompute(): void {
      for (const worker of open())
        ctx.db.write((tx) => {
          const run = readRun(tx, worker.run_id);
          if (run) d.follow(tx, run.id, run.status);
          const caller = worker.parent_run_id ? readRun(tx, worker.parent_run_id) : undefined;
          if (caller && TERMINAL.has(caller.status)) d.controls.callerEnded(tx, caller.id);
        });
      settle();
    },
    /** With the scheduler's 5 s pass: a full day in the queue, and follow-ups refused for now. */
    tick(): void {
      const before = ctx.clock.now() - QUEUED_MAX_MS;
      for (const worker of late.all(before) as WorkerRow[])
        ctx.db.write((tx) => d.controls.cancelTree(tx, worker, 'system' satisfies Principal));
      if (ctx.killSwitch.isEngaged()) return;
      settle();
    },
  };
}
