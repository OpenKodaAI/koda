import { createHash } from 'node:crypto';
import type { AutomationsCtx } from './context';
import { settle } from './finish';
import { patchRun, type AutomationRow, type RunRow } from './rows';

/** The command that decides whether a run is worth a model call (L18 §5.4). */
export function createPrechecks(ctx: AutomationsCtx, wanted: (run: RunRow) => boolean) {
  const { db } = ctx;
  const running = new Map<string, AbortController>();

  return {
    /** The output that lets the run go on. Null when the run ended here. */
    async run(automation: AutomationRow, run: RunRow): Promise<string | null> {
      if (automation.precheck_argv === null || automation.agent_id === null) return '';
      const argv = JSON.parse(automation.precheck_argv) as [string, ...string[]];
      db.write((tx) => {
        patchRun(tx.conn, run.id, {
          status: 'prechecking',
          started_at: run.started_at ?? ctx.clock.now(),
        });
        ctx.touch(tx, automation.id);
      });
      const controller = new AbortController();
      running.set(run.id, controller);
      const result = await ctx
        .precheck({
          agentId: automation.agent_id,
          hostId: automation.host_id,
          argv,
          cwd: automation.precheck_cwd,
          signal: controller.signal,
        })
        .finally(() => running.delete(run.id));
      if (!wanted(run)) return null;
      if (result.kind === 'exit' && result.code === 0) {
        const fingerprint = createHash('sha256').update(result.stdout).digest('hex');
        const same =
          automation.skip_if_unchanged === 1 && fingerprint === automation.last_fingerprint;
        if (!same) {
          db.write((tx) => patchRun(tx.conn, run.id, { fingerprint }));
          return result.stdout;
        }
        settle(ctx, run.id, { status: 'skipped', reason: 'unchanged' }, {});
      } else if (result.kind === 'exit' && result.code === 1)
        settle(ctx, run.id, { status: 'skipped', reason: 'precheck' }, {});
      else settle(ctx, run.id, { status: 'failed', code: 'automation.precheck_failed' }, {});
      return null;
    },
    stop: (runId: string) => running.get(runId)?.abort(),
    stopAll() {
      for (const controller of running.values()) controller.abort();
    },
  };
}
