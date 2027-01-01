import * as z from 'zod';
import type { ReadContext, ReadDefinition } from '../../db';
import { eachHour, groupCollector, pointCollector, type GroupRow, type PointRow } from './hours.ts';
import {
  HOURLY_SUMS,
  SpanSchema,
  UsageFilterSchema,
  adder,
  adderOf,
  matching,
  type Adder,
  type Span,
  type Sums,
  type Tally,
} from './tally.ts';

/** The reads of `reports.usage`, `reports.series` and `usage.agentStats` (L21 §5.9.1 to §5.9.5). */

export interface ProviderGroup extends GroupRow {
  brand: string;
  /** Every call went to a model that costs nothing. */
  local: boolean;
}

export interface ReportData {
  total: Tally;
  previous: Tally;
  activeAgents: number;
  points: PointRow[];
  providers: ProviderGroup[];
  models: GroupRow[];
  agents: GroupRow[];
  projects: GroupRow[];
  /** Requests for each hour of the week, from Monday at 00. */
  hours: number[];
  /** The calendar month of the budget, without the filter. */
  month: Tally;
  /** The money of each day of `recent`, without the filter. Days without a call are missing. */
  recentDays: { day: string; tally: Tally }[];
}

const input = z.object({
  span: SpanSchema,
  previous: SpanSchema,
  filter: UsageFilterSchema,
  unit: z.enum(['hour', 'day']),
  month: SpanSchema,
  recent: SpanSchema,
});

export const reportRead: ReadDefinition<z.infer<typeof input>, ReportData> = {
  name: 'usage.report',
  input,
  run(ctx, { span, previous, filter, unit, month, recent }) {
    const total = adder();
    const before = adder();
    const points = pointCollector(unit);
    const providers = groupCollector(
      (row) => row.provider,
      (row) => row.providerLabel,
    );
    const models = groupCollector(
      (row) => row.model,
      (row) => row.modelLabel,
    );
    const agents = groupCollector(
      (row) => row.agent,
      () => '',
    );
    const projects = groupCollector(
      (row) => row.project,
      () => '',
    );
    const groups = [providers, models, agents, projects];
    const brands = new Map<string, { brand: string; local: boolean }>();
    const hours = new Array<number>(7 * 24).fill(0);
    eachHour(ctx, span, filter, (row) => {
      total.add(row);
      points.add(row);
      for (const group of groups) group.add(row);
      const local = (brands.get(row.provider)?.local ?? true) && row.source === 'local';
      brands.set(row.provider, { brand: row.brand, local });
      const hour = row.weekday * 24 + Number(row.bucket.slice(11, 13));
      hours[hour] = (hours[hour] ?? 0) + row.requests;
    });
    eachHour(ctx, previous, filter, (row) => {
      before.add(row);
      for (const group of groups) group.addPrevious(row);
    });
    const agentRows = agents.rows();
    return {
      total: total.tally(),
      previous: before.tally(),
      activeAgents: agentRows.filter(({ id }) => id !== '').length,
      points: points.rows(),
      providers: providers.rows().map((row) => ({
        ...row,
        ...(brands.get(row.id) ?? { brand: '', local: false }),
      })),
      models: models.rows(),
      agents: agentRows,
      projects: projects.rows(),
      hours,
      ...budgetData(ctx, month, recent),
    };
  },
};

function budgetData({ conn }: ReadContext, month: Span, recent: Span) {
  const total = adder();
  const sums = conn.prepare(
    `select ${HOURLY_SUMS} from usage_hourly
      where local_bucket >= @from and local_bucket <= @to group by source`,
  );
  for (const row of sums.iterate(month) as IterableIterator<Sums>) total.add(row);
  const days = new Map<string, Adder>();
  const daily = conn.prepare(
    `select substr(local_bucket, 1, 10) as day, ${HOURLY_SUMS} from usage_hourly
      where local_bucket >= @from and local_bucket <= @to group by day, source order by day`,
  );
  for (const row of daily.iterate(recent) as IterableIterator<Sums & { day: string }>)
    adderOf(days, row.day).add(row);
  return {
    month: total.tally(),
    recentDays: [...days].map(([day, sum]) => ({ day, tally: sum.tally() })),
  };
}

const seriesInput = input.pick({ span: true, filter: true, unit: true });

/** The points of one row of a breakdown, or of one agent. */
export const seriesRead: ReadDefinition<
  z.infer<typeof seriesInput>,
  { total: Tally; points: PointRow[] }
> = {
  name: 'usage.series',
  input: seriesInput,
  run(ctx, { span, filter, unit }) {
    const total = adder();
    const points = pointCollector(unit);
    eachHour(ctx, span, filter, (row) => {
      total.add(row);
      points.add(row);
    });
    return { total: total.tally(), points: points.rows() };
  },
};

const seenInput = z.array(UsageFilterSchema).max(4);

/** Whether each filter matches a call of any time. The hours outlive the calls. */
export const seenRead: ReadDefinition<z.infer<typeof seenInput>, boolean> = {
  name: 'usage.seen',
  input: seenInput,
  run: ({ conn }, filters) =>
    filters.every((filter) => {
      const { where, values } = matching({ from: '0', to: '9' }, filter, 'hourly');
      return (
        conn
          .prepare(`select exists (select 1 from usage_hourly where ${where})`)
          .pluck()
          .get(values) === 1
      );
    }),
};
