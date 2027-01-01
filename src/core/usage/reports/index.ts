import type {
  AgentUsageStats,
  CostSubjectSchema,
  SessionUsageRow,
  Usage,
  UsagePoint,
  UsageReport,
} from '@koda/contracts/entities/reports';
import type * as z from 'zod';
import type { ReadDefinition } from '../../db';
import { KodaError, idTime } from '../../kernel';
import { localBucket } from '../buckets';
import { deletedRead, exportRead } from '../reads/export';
import { reportRead, seenRead, seriesRead } from '../reads/report';
import { type COST_COLUMNS, costRead, sessionLedgerRead } from '../reads/sessions';
import type { UsageFilter } from '../reads/tally';
import type { ReportsDeps } from '../report-ports';
import { budgetMonth, budgetOf } from './budget';
import { EXPORT_TIMEOUT_MS, REPORT_TIMEOUT_MS, filterOf, type ReportQuery } from './filter';
import { reportPlans } from './plans';
import { periodsOf, type Period, type ReportRange } from './range';
import { createSessionPages, type SessionQuery } from './sessions';
import { sessionSteps } from './steps';
import { breakdownsOf, heatmapOf, pointsOf, providersOf, totalsOf, usageOf } from './views';

const REPORT_SESSIONS = 50;

export type SeriesQuery = ReportQuery & {
  dimension: 'provider' | 'model' | 'agent' | 'project';
  id: string;
};

/** `reports.*` and the reads of `usage.*` (L21 §3). They run on reader threads. */
export interface Reports {
  usage(filter: ReportQuery, signal?: AbortSignal): Promise<UsageReport>;
  series(query: SeriesQuery, signal?: AbortSignal): Promise<UsagePoint[]>;
  sessions(
    query: SessionQuery,
    signal?: AbortSignal,
  ): Promise<{ items: SessionUsageRow[]; nextCursor: string | null }>;
  sessionSteps(sessionId: string, signal?: AbortSignal): Promise<ReturnType<typeof sessionSteps>>;
  export(
    filter: ReportQuery,
    signal?: AbortSignal,
  ): Promise<{ value: { blobId: string; rows: number; truncated: boolean }; changeSeq: number }>;
  agentStats(agentId: string, signal?: AbortSignal): Promise<AgentUsageStats>;
  costOf(
    subject: z.input<typeof CostSubjectSchema>,
    signal?: AbortSignal,
  ): Promise<Usage & { truncated: boolean }>;
}

const spanOf = ({ from, to }: Period) => ({ from, to });
const unitOf = (range: ReportRange) => (range === '24h' ? 'hour' : 'day');

/** The rows that stand for calls without a connection, an agent or a project. */
const NO_ID = { provider: 'device', model: undefined, agent: 'system', project: 'none' };

export function createReports(deps: ReportsDeps): Reports {
  const { readers, clock, names } = deps;
  const read = <I, O>(definition: ReadDefinition<I, O>, input: I, signal?: AbortSignal) =>
    readers.read(definition, input, {
      signal,
      timeoutMs: REPORT_TIMEOUT_MS,
      timeoutCode: 'usage.report_timeout',
    });
  const sessions = createSessionPages(deps);

  /** An id is fine when its owner knows it or a call was made with it. */
  async function known(filter: UsageFilter, signal?: AbortSignal): Promise<void> {
    const { provider_id: provider, agent_id: agent, project_id: project } = filter;
    const model = filter.model_id;
    const unknown: UsageFilter[] = [];
    if (provider && !names.connections([provider]).has(provider))
      unknown.push({ provider_id: provider });
    if (agent && !names.agents([agent]).has(agent)) unknown.push({ agent_id: agent });
    if (project && !names.projects([project]).has(project)) unknown.push({ project_id: project });
    if (model && !names.knownModel(model)) unknown.push({ model_id: model });
    if (unknown.length > 0 && !(await read(seenRead, unknown, signal)))
      throw new KodaError('usage.invalid_filter', { detail: 'unknown id' });
  }

  async function points(range: ReportRange, filter: UsageFilter, signal?: AbortSignal) {
    const { zone } = deps.bounds();
    const { current } = periodsOf(range, clock.now(), zone);
    const input = { span: spanOf(current), filter, unit: unitOf(range) } as const;
    const { total, points: rows } = await read(seriesRead, input, signal);
    return { total, points: pointsOf(current, rows, zone) };
  }

  return {
    async usage({ range, ...ids }, signal) {
      const filter = filterOf(ids);
      await known(filter, signal);
      const now = clock.now();
      const { zone } = deps.bounds();
      const { current, previous } = periodsOf(range, now, zone);
      const month = budgetMonth(now, zone);
      const [data, page] = await Promise.all([
        read(
          reportRead,
          {
            span: spanOf(current),
            previous: spanOf(previous),
            filter,
            unit: unitOf(range),
            month: month.month,
            recent: month.recent,
          },
          signal,
        ),
        sessions({ range, ...ids, limit: REPORT_SESSIONS }, signal),
      ]);
      return {
        range,
        totals: totalsOf(data),
        series: pointsOf(current, data.points, zone),
        byProvider: providersOf(data, names, reportPlans(deps.plans, current, zone, now)),
        ...breakdownsOf(data, names),
        activityHeatmap: heatmapOf(data.hours),
        sessions: page.items,
        budget: budgetOf(month, data, deps.budget()),
      };
    },

    async series({ range, dimension, id, ...ids }, signal) {
      const filter = filterOf(ids);
      const column = `${dimension}_id` as const;
      const value = id === NO_ID[dimension] ? '' : id;
      // A row outside the filter has no calls in it.
      const nothing = filter[column] !== undefined && filter[column] !== value;
      const row: UsageFilter = { ...filter, [column]: value };
      await known(filter, signal);
      await known(row, signal);
      if (!nothing) return (await points(range, row, signal)).points;
      const { zone } = deps.bounds();
      return pointsOf(periodsOf(range, clock.now(), zone).current, [], zone);
    },

    async sessions(query, signal) {
      await known(filterOf(query), signal);
      return sessions(query, signal);
    },

    async sessionSteps(sessionId, signal) {
      const facts = deps.steps.steps(sessionId);
      if (!facts) throw new KodaError('usage.not_found');
      return sessionSteps(facts, await read(sessionLedgerRead, { sessionId }, signal), clock.now());
    },

    async export({ range, ...ids }, signal) {
      const filter = filterOf(ids);
      await known(filter, signal);
      const { zone, frozenBefore } = deps.bounds();
      const span = spanOf(periodsOf(range, clock.now(), zone).current);
      const truncated =
        frozenBefore !== null &&
        span.from < frozenBefore &&
        (await read(deletedRead, { from: span.from, frozenBefore, filter }, signal));
      let rows = 0;
      async function* text() {
        const pages = readers.stream(
          exportRead,
          { span, filter },
          { signal, timeoutMs: EXPORT_TIMEOUT_MS, timeoutCode: 'usage.report_timeout' },
        );
        for await (const page of pages) {
          rows += page.rows;
          yield page.text;
        }
      }
      const { blobId, changeSeq } = await deps.saveExport(text());
      return { value: { blobId, rows, truncated }, changeSeq };
    },

    async agentStats(agentId, signal) {
      const filter = { agent_id: agentId };
      await known(filter, signal);
      const { total, points: days } = await points('7d', filter, signal);
      const { tokens, billedUsd, equivalentUsd, unpricedRequests } = usageOf(total);
      return {
        tokensThisWeek: tokens,
        billedThisWeekUsd: billedUsd,
        equivalentThisWeekUsd: equivalentUsd,
        costPartial: unpricedRequests > 0,
        tokensByDay: days.map((d) => d.inputTokens + d.outputTokens + d.cachedTokens),
      };
    },

    async costOf(subject, signal) {
      const [[kind = 'sessionId', id = ''] = []] = Object.entries(subject) as [
        keyof typeof COST_COLUMNS,
        string,
      ][];
      const tally = await read(costRead, { subject: kind, id }, signal);
      const { zone, frozenBefore } = deps.bounds();
      const began = idTime(id);
      return {
        ...usageOf(tally),
        // Work that began after the bound still has every call.
        truncated:
          frozenBefore !== null &&
          (began === null || localBucket(began, zone).bucket < frozenBefore),
      };
    },
  };
}
