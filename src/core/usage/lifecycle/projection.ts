import type Database from 'better-sqlite3';

/**
 * SQL that takes ledger rows out of `usage_hourly`, puts them back and compares the two tables
 * (L21 §2.3, §5.6, §5.10 invariant 6). A null id in the ledger is `''` in the projection.
 */

const KEYS = [
  'local_bucket',
  'provider_id',
  'credential_id',
  'model_id',
  'agent_id',
  'project_id',
  'source',
  'purpose',
] as const;
const SUMS = [
  '"rows"',
  'requests',
  'cli_turns',
  'input_tokens',
  'cache_read_tokens',
  'cache_write_tokens',
  'output_tokens',
  'tokens_total',
  'billed_micro',
  'equivalent_micro',
  'unpriced',
  'estimated',
] as const;
const LABELS = ['provider_brand', 'provider_label', 'model_label'] as const;

const keys = KEYS.join(', ');
const sums = SUMS.join(', ');
const labels = LABELS.join(', ');
const COLUMNS = `${keys}, local_weekday, ${sums}, ${labels}`;
const sameKey = (a: string, b: string) =>
  KEYS.map((key) => `${a}.${key} = ${b}.${key}`).join(' and ');

/**
 * The projection of the ledger rows that match `where`. With one `max()`, SQLite takes the plain
 * columns from the newest row, so the labels are those of the last call.
 */
const grouped = (where: string) => `
select local_bucket, ifnull(provider_id, '') as provider_id,
  ifnull(credential_id, '') as credential_id, model_id, ifnull(agent_id, '') as agent_id,
  ifnull(project_id, '') as project_id, source, purpose, local_weekday,
  count(*) as "rows", sum(coalesce(calls, 1)) as requests, sum(calls is null) as cli_turns,
  sum(input_tokens) as input_tokens, sum(cache_read_tokens) as cache_read_tokens,
  sum(cache_write_5m_tokens + cache_write_1h_tokens) as cache_write_tokens,
  sum(output_tokens) as output_tokens, sum(tokens_total) as tokens_total,
  ifnull(sum(billed_micro), 0) as billed_micro,
  ifnull(sum(equivalent_micro), 0) as equivalent_micro,
  sum(cost_micro is null) as unpriced, sum(estimated) as estimated,
  provider_brand, provider_label, model_label, max(rowid) as latest
from usage_events where ${where} group by 1, 2, 3, 4, 5, 6, 7, 8`;

const IDS = 'id in (select value from json_each(@ids))';
const BUCKETS = 'local_bucket in (select value from json_each(@buckets))';
const RANGE = 'local_bucket >= @from and local_bucket <= @to';

export interface Projection {
  /** Takes the contribution of these rows out of the buckets they have now. */
  take(ids: readonly string[]): void;
  /** Adds the contribution of these rows to the buckets they have now. */
  add(ids: readonly string[]): void;
  /** Gives each group of these buckets the labels of its last call. */
  relabel(buckets: readonly string[]): void;
  /** Whether the buckets of the range (both ends included) equal the ledger. */
  equals(from: string, to: string): boolean;
  /** Writes the buckets of the range again from the ledger. */
  rebuild(from: string, to: string): void;
}

export function prepareProjection(conn: Database.Database): Projection {
  const take = conn.prepare(
    `update usage_hourly set ${SUMS.map((sum) => `${sum} = usage_hourly.${sum} - c.${sum}`).join(', ')}
       from (${grouped(IDS)}) c where ${sameKey('usage_hourly', 'c')}`,
  );
  const clear = conn.prepare(
    `delete from usage_hourly where "rows" = 0
       and local_bucket in (select local_bucket from usage_events where ${IDS})`,
  );
  const add = conn.prepare(
    `insert into usage_hourly (${COLUMNS}) select ${COLUMNS} from (${grouped(IDS)}) where true
     on conflict (${keys}) do update set
       ${SUMS.map((sum) => `${sum} = usage_hourly.${sum} + excluded.${sum}`).join(', ')}`,
  );
  const relabel = conn.prepare(
    `update usage_hourly set ${LABELS.map((label) => `${label} = c.${label}`).join(', ')}
       from (${grouped(BUCKETS)}) c where ${sameKey('usage_hourly', 'c')}`,
  );
  const facts = `${keys}, local_weekday, ${sums}`;
  const raw = `select ${facts} from (${grouped(RANGE)})`;
  const kept = `select ${facts} from usage_hourly where ${RANGE}`;
  const differs = conn
    .prepare(`select exists (${raw} except ${kept}) or exists (${kept} except ${raw})`)
    .pluck();
  const drop = conn.prepare(`delete from usage_hourly where ${RANGE}`);
  const refill = conn.prepare(
    `insert into usage_hourly (${COLUMNS}) select ${COLUMNS} from (${grouped(RANGE)})`,
  );
  return {
    take(ids) {
      const param = { ids: JSON.stringify(ids) };
      take.run(param);
      clear.run(param);
    },
    add: (ids) => void add.run({ ids: JSON.stringify(ids) }),
    relabel: (buckets) => void relabel.run({ buckets: JSON.stringify([...new Set(buckets)]) }),
    equals: (from, to) => differs.get({ from, to }) === 0,
    rebuild(from, to) {
      drop.run({ from, to });
      refill.run({ from, to });
    },
  };
}
