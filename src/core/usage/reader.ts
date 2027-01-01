import type { Db } from '../db';
import type { Clock } from '../kernel';
import { localBucket, resolveZone } from './buckets';

/**
 * `UsageReader` (L21 §5.9.10, R4124): what one run tree, one automation run or one agent used, for
 * the modules that show it before the M8 reports exist. Billed and API-equivalent money stay
 * apart. A component is null when calls of its source exist and none has a price (§5.3): an
 * unknown cost is never shown as zero.
 */

export interface UsageTotals {
  billedMicro: number | null;
  equivalentMicro: number | null;
  tokens: number;
  requests: number;
  /** Requests without a price: the money is a lower bound when this is above zero. */
  unpricedRequests: number;
}

export interface UsageReader {
  /** Every ledger row under the root run, its workers and summaries included. */
  costOfTree(rootRunId: string): UsageTotals;
  costOfAutomationRun(automationRunId: string): UsageTotals;
  /** The last `days` local days including today; `tokensByDay` is oldest first. */
  agentTotals(agentId: string, days: number): UsageTotals & { tokensByDay: number[] };
}

interface Group {
  day?: string;
  source: string;
  rows: number;
  unpriced: number;
  requests: number;
  tokens: number;
  cost: number;
}

function total(groups: readonly Group[]): UsageTotals {
  const sum = (key: 'rows' | 'unpriced' | 'requests' | 'tokens' | 'cost', source?: string) =>
    groups.reduce((n, g) => n + (source === undefined || g.source === source ? g[key] : 0), 0);
  const money = (source: string) =>
    sum('rows', source) > 0 && sum('rows', source) === sum('unpriced', source)
      ? null
      : sum('cost', source);
  return {
    billedMicro: money('api'),
    equivalentMicro: money('subscription'),
    tokens: sum('tokens'),
    requests: sum('requests'),
    unpricedRequests: sum('unpriced'),
  };
}

const DAY_MS = 24 * 60 * 60 * 1000;

export function createUsageReader(deps: {
  db: Pick<Db, 'conn'>;
  clock: Clock;
  /** The `timezone` setting (`auto` = the machine's zone). */
  timezone: () => string;
}): UsageReader {
  const { conn } = deps.db;
  const raw = (cut: string) =>
    conn.prepare<[string], Group>(
      `select source, count(*) as rows, sum(cost_micro is null) as unpriced,
              sum(coalesce(calls, 1)) as requests, sum(tokens_total) as tokens,
              coalesce(sum(cost_micro), 0) as cost
         from usage_events where ${cut} = ? group by source`,
    );
  const tree = raw('root_run_id');
  const automationRun = raw('automation_run_id');
  const agent = conn.prepare<[string, string, string], Group>(
    `select substr(local_bucket, 1, 10) as day, source, sum(rows) as rows,
            sum(unpriced) as unpriced, sum(requests) as requests, sum(tokens_total) as tokens,
            sum(billed_micro + equivalent_micro) as cost
       from usage_hourly
      where agent_id = ? and local_bucket >= ? and substr(local_bucket, 1, 10) <= ?
      group by day, source`,
  );
  return {
    costOfTree: (rootRunId) => total(tree.all(rootRunId)),
    costOfAutomationRun: (id) => total(automationRun.all(id)),
    agentTotals(agentId, days) {
      const zone = resolveZone(deps.timezone(), deps.clock.zone());
      const today = localBucket(deps.clock.now(), zone).bucket.slice(0, 10);
      // Calendar days, so a day of 23 or 25 hours counts once.
      const noon = Date.parse(`${today}T12:00:00Z`);
      const dates = Array.from({ length: days }, (_, i) =>
        new Date(noon - (days - 1 - i) * DAY_MS).toISOString().slice(0, 10),
      );
      const groups = agent.all(agentId, dates[0] ?? today, today);
      return {
        ...total(groups),
        tokensByDay: dates.map((day) =>
          groups.reduce((n, g) => n + (g.day === day ? g.tokens : 0), 0),
        ),
      };
    },
  };
}
