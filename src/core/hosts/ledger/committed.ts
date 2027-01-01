import type { Db } from '../../db';

/**
 * What the runs on hosts may still spend (L24b §5.17, L09 §5.13 "Host runs"). A host counts the
 * caps that it was given, so until its run has ended this desktop counts that money as gone. Only
 * the first run of a tree holds a cap: the runs below it spend from the same one.
 */
export interface TreeSpend {
  billedMicro: number;
  equivalentMicro: number;
}

export function createCommittedSpend(
  db: Pick<Db, 'conn'>,
  spentBy: (rootRunId: string) => TreeSpend,
) {
  const open = db.conn.prepare(
    `select h.run_id as id, h.run_cap_micro_usd as run, h.period_cap_micro_usd as period,
            h.cap_basis as basis
       from host_runs h join runs r on r.id = h.run_id
      where h.kind = 'root' and h.state in ('outbox', 'dispatching', 'accepted')
        and (@agentId is null or r.agent_id = @agentId) and h.run_id is not @exceptRoot`,
  );
  return ({ agentId, exceptRoot }: { agentId?: string; exceptRoot?: string }): number => {
    const rows = open.all({ agentId: agentId ?? null, exceptRoot: exceptRoot ?? null }) as {
      id: string;
      run: number | null;
      period: number | null;
      basis: 'billed' | 'equivalent';
    }[];
    let sum = 0;
    for (const { id, run, period, basis } of rows) {
      const caps = [run, period].filter((cap) => cap !== null);
      // Without a cap nothing says how much it will be.
      if (!caps.length) continue;
      const { billedMicro, equivalentMicro } = spentBy(id);
      const spent = basis === 'billed' ? billedMicro : billedMicro + equivalentMicro;
      sum += Math.max(0, Math.min(...caps) - spent);
    }
    return sum;
  };
}
