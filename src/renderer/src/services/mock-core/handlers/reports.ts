import type { UsageReport } from '@koda/contracts/entities/reports';
import type { InputOf } from '../../procedures';
import { sha256 } from '../../binary';
import { fail, optionalKey, result } from '../kernel';
import { periodsOf, within } from '../usage/periods';
import { COLUMN, matching, pointsOf, reportOf, type ReportIds } from '../usage/report';
import { usageOf } from '../usage/rows';
import { sessionPage, sessionSteps } from '../usage/sessions';
import { csvOf } from '../usage/export';
import type { MockContext, MockHandlers } from './types';

const HOUR = 3_600_000;

/** An id is fine when it exists or a call was made with it (L21 §3). */
function check(ctx: MockContext, { agentId, modelId, projectId }: ReportIds) {
  const { state, sim } = ctx;
  const unknown: ReportIds[] = [];
  if (agentId !== undefined && !state.agents.some((row) => row.id === agentId))
    unknown.push({ agentId });
  if (modelId !== undefined && !state.providers.models.some((row) => row.id === modelId))
    unknown.push({ modelId });
  if (projectId !== undefined && !state.code.repos.has(projectId)) unknown.push({ projectId });
  if (unknown.length === 0) return;
  const rows = sim.usage.rows();
  if (unknown.some((ids) => matching(rows, ids).length === 0))
    fail('usage.invalid_filter', 'unknown id');
}

function pageOf(ctx: MockContext, input: InputOf<'reports.sessions'>) {
  const { range, agentId, modelId, projectId, ...query } = input;
  const ids = { agentId, modelId, projectId };
  check(ctx, ids);
  const now = ctx.kernel.now();
  const all = ctx.sim.usage.rows();
  const rows = within(matching(all, ids), periodsOf(range, now).current);
  return sessionPage(all, rows, query, ctx.sim.facts, now);
}

function report(ctx: MockContext, input: InputOf<'reports.usage'>): UsageReport {
  check(ctx, input);
  return {
    ...reportOf(ctx.state, ctx.sim.usage.rows(), input, ctx.kernel.now()),
    sessions: pageOf(ctx, { ...input, limit: 50 }).items,
  };
}

function series(ctx: MockContext, input: InputOf<'reports.series'>) {
  const { range, dimension, id, ...ids } = input;
  check(ctx, ids);
  const all = ctx.sim.usage.rows();
  const own = all.filter((row) => COLUMN[dimension](row) === id);
  const connection = ctx.state.providers.connections.some((row) => row.id === id);
  if (own.length === 0 && !['device', 'system', 'none'].includes(id)) {
    if (dimension === 'provider' && !connection) fail('usage.invalid_filter', 'unknown id');
    if (dimension !== 'provider') check(ctx, { [`${dimension}Id`]: id });
  }
  const { current } = periodsOf(range, ctx.kernel.now());
  return pointsOf(range, current, within(matching(own, ids), current));
}

async function save(ctx: MockContext, input: InputOf<'reports.export'>) {
  const { range, agentId, modelId, projectId } = input;
  const ids = { agentId, modelId, projectId };
  check(ctx, ids);
  const { current } = periodsOf(range, ctx.kernel.now());
  const rows = within(matching(ctx.sim.usage.rows(), ids), current);
  const bytes = new TextEncoder().encode(csvOf(rows));
  const blobId = `blb_${await sha256(bytes)}`;
  const { files } = ctx.state;
  const owner = `export:${blobId}`;
  files.store({ name: 'usage.csv', mime: 'text/csv', bytes, blobId }, owner);
  ctx.kernel.timers.setTimeout(() => files.release(owner), HOUR);
  return result(
    { blobId, rows: rows.length, truncated: false },
    ctx.kernel.change('storage', blobId),
  );
}

/** `reports.*` and the M8 part of `usage.*` (L21 §3), added up from the rows of the mock's ledger. */
export const reportHandlers: MockHandlers = {
  'reports.usage': (input, ctx) => report(ctx, input as InputOf<'reports.usage'>),
  'reports.series': (input, ctx) => series(ctx, input as InputOf<'reports.series'>),
  'reports.sessions': (input, ctx) => pageOf(ctx, input as InputOf<'reports.sessions'>),
  'reports.sessionSteps': (input, ctx) => {
    const id = String(input.sessionId);
    const fact = ctx.sim.facts(id, ctx.kernel.now());
    if (!fact) fail('usage.not_found', id);
    return sessionSteps(
      ctx.sim.usage.rows().filter((row) => row.sessionId === id),
      fact,
    );
  },
  'reports.limits': (_input, ctx) => ctx.sim.limits.list(),
  'reports.export': (input, ctx) =>
    ctx.kernel.once(optionalKey(input), 'reports.export', () =>
      save(ctx, input as InputOf<'reports.export'>),
    ),
  'usage.agentStats': (input, ctx) => {
    const { agentId } = input as InputOf<'usage.agentStats'>;
    check(ctx, { agentId });
    const { current } = periodsOf('7d', ctx.kernel.now());
    const rows = within(matching(ctx.sim.usage.rows(), { agentId }), current);
    const usage = usageOf(rows);
    return {
      tokensThisWeek: usage.tokens,
      billedThisWeekUsd: usage.billedUsd,
      equivalentThisWeekUsd: usage.equivalentUsd,
      costPartial: usage.unpricedRequests > 0,
      tokensByDay: pointsOf('7d', current, rows).map(
        (day) => day.inputTokens + day.outputTokens + day.cachedTokens,
      ),
    };
  },
  'usage.costOf': (input, ctx) => {
    const rows = ctx.sim.usage
      .rows()
      .filter(
        (row) =>
          (typeof input.sessionId === 'string' && row.sessionId === input.sessionId) ||
          (typeof input.rootRunId === 'string' && row.runId === input.rootRunId),
      );
    return { ...usageOf(rows), truncated: false };
  },
  'usage.setAlertRule': (input, ctx) =>
    ctx.kernel.once(optionalKey(input), 'usage.setAlertRule', () => {
      const { providerId, enabled, threshold } = input as InputOf<'usage.setAlertRule'>;
      if (!ctx.state.providers.connections.some((row) => row.id === providerId))
        fail('usage.invalid_filter', 'unknown connection');
      const rule = ctx.sim.limits.setRule(providerId, {
        ...(enabled === undefined ? {} : { enabled }),
        ...(threshold === undefined ? {} : { threshold }),
      });
      return result(rule, ctx.kernel.change('usage', providerId));
    }),
};
