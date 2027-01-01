import type { TodayUsage } from '@koda/contracts/entities/usage';
import type { Clock } from '../kernel';
import type { Db } from '../db';
import { localBucket, nextLocalDayAt, resolveZone } from './buckets';
import { createPeriodGuard } from './local-period';

/**
 * L21 §5.9.9 `TodayUsage` (`usage.today`, L22's today fields): the local day's `Usage` fields and
 * the top three models by tokens, read from `usage_hourly`. A money component is `null` when the
 * day holds rows of that source (`api` for billed, `subscription` for equivalent) and none of them
 * is priced, and 0 when it holds no row of that source (§5.3). Nothing is added across sources.
 * Tokens written to a cache are input (R4400). While a zone change moves the hours, the day is read
 * from the ledger rows (R4665).
 */

export interface TodaySource {
  today(): TodayUsage;
  /** When the current local day ends (UTC ms): "today" rolls over then (adv-m3 renderer #10). */
  dayEndsAt?(): number;
}

interface Group {
  model_id: string;
  label: string;
  source: string;
  rows: number;
  unpriced: number;
  requests: number;
  cli_turns: number;
  input: number;
  cache: number;
  output: number;
  tokens: number;
  billed: number;
  equivalent: number;
  estimated: number;
}

interface Money {
  rows: number;
  unpriced: number;
  sum: number;
}

const emptyMoney = (): Money => ({ rows: 0, unpriced: 0, sum: 0 });
const moneyOf = (m: Money): number | null => (m.rows > 0 && m.unpriced === m.rows ? null : m.sum);

export function createToday(deps: {
  db: Pick<Db, 'conn'>;
  clock: Clock;
  /** The `timezone` setting (`auto` = the machine's zone). */
  timezone: () => string;
}): TodaySource {
  const groups = deps.db.conn.prepare(
    `select model_id, max(model_label) as label, source,
            sum(rows) as rows, sum(unpriced) as unpriced, sum(requests) as requests,
            sum(cli_turns) as cli_turns, sum(input_tokens + cache_write_tokens) as input,
            sum(cache_read_tokens) as cache, sum(output_tokens) as output,
            sum(tokens_total) as tokens, sum(billed_micro) as billed,
            sum(equivalent_micro) as equivalent, sum(estimated) as estimated
       from usage_hourly where substr(local_bucket, 1, 10) = ?
      group by model_id, source`,
  );
  const guard = createPeriodGuard(deps.db);
  const rawGroups = deps.db.conn.prepare(
    `select model_id, max(model_label) as label, source,
            count(*) as rows, sum(cost_micro is null) as unpriced,
            sum(coalesce(calls, 1)) as requests, sum(calls is null) as cli_turns,
            sum(input_tokens + cache_write_5m_tokens + cache_write_1h_tokens) as input,
            sum(cache_read_tokens) as cache, sum(output_tokens) as output,
            sum(tokens_total) as tokens, coalesce(sum(billed_micro), 0) as billed,
            coalesce(sum(equivalent_micro), 0) as equivalent, sum(estimated) as estimated
       from usage_events where at >= ? and at < ?
      group by model_id, source`,
  );
  return {
    dayEndsAt: () =>
      nextLocalDayAt(deps.clock.now(), resolveZone(deps.timezone(), deps.clock.zone())),
    today() {
      const zone = resolveZone(deps.timezone(), deps.clock.zone());
      const day = localBucket(deps.clock.now(), zone).bucket.slice(0, 10);
      const at = guard(day, zone);
      const rows = (at ? rawGroups.all(at.from, at.to) : groups.all(day)) as Group[];
      const billed = emptyMoney();
      const equivalent = emptyMoney();
      const sum = {
        input: 0,
        output: 0,
        cached: 0,
        tokens: 0,
        requests: 0,
        cliTurns: 0,
        unpriced: 0,
        estimated: 0,
      };
      const models = new Map<
        string,
        { label: string; tokens: number; billed: Money; equivalent: Money }
      >();
      for (const row of rows) {
        sum.input += row.input;
        sum.output += row.output;
        sum.cached += row.cache;
        sum.tokens += row.tokens;
        sum.requests += row.requests;
        sum.cliTurns += row.cli_turns;
        sum.unpriced += row.unpriced;
        sum.estimated += row.estimated;
        const model = models.get(row.model_id) ?? {
          label: row.label,
          tokens: 0,
          billed: emptyMoney(),
          equivalent: emptyMoney(),
        };
        model.tokens += row.tokens;
        for (const [source, total, key, value] of [
          ['api', billed, 'billed', row.billed],
          ['subscription', equivalent, 'equivalent', row.equivalent],
        ] as const) {
          if (row.source !== source) continue;
          for (const target of [total, model[key]]) {
            target.rows += row.rows;
            target.unpriced += row.unpriced;
            target.sum += value;
          }
        }
        models.set(row.model_id, model);
      }
      const top = [...models.entries()]
        .sort((a, b) => b[1].tokens - a[1].tokens || a[0].localeCompare(b[0]))
        .slice(0, 3)
        .map(([modelId, m]) => ({
          modelId,
          label: m.label,
          tokens: m.tokens,
          billedMicro: moneyOf(m.billed),
          equivalentMicro: moneyOf(m.equivalent),
          share: sum.tokens > 0 ? m.tokens / sum.tokens : 0,
        }));
      return {
        inputTokens: sum.input,
        outputTokens: sum.output,
        cachedTokens: sum.cached,
        tokens: sum.tokens,
        requests: sum.requests,
        cliTurns: sum.cliTurns,
        billedMicro: moneyOf(billed),
        equivalentMicro: moneyOf(equivalent),
        unpricedRequests: sum.unpriced,
        estimatedRequests: sum.estimated,
        topModels: top,
      };
    },
  };
}
