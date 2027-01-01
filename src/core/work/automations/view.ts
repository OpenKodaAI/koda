import type { Automation, AutomationDetail, Routine } from '@koda/contracts/entities/automations';
import type { AutomationRun } from '@koda/contracts/entities/automation-runs';
import type { RoutineTrigger } from '@koda/contracts/entities/automation-trigger';
import { toIso } from '../../kernel';
import type { AutomationsCtx } from './context';
import { ifReadable, occurrencesUntil } from './cron';
import { eventTriggerOf } from './external';
import type { AutomationRow, RunRow } from './rows';
import { nextRun } from './schedule';

/** Rows as clients read them (L18 §3.1, §9). */

const YEARS = 5 * 366 * 24 * 3_600_000;
const parsed = <T>(json: string | null): T | undefined =>
  json === null ? undefined : (JSON.parse(json) as T);
/** Ids and enumerations were checked when the row was written. */
const known = <T>(value: unknown) => value as T;

export function triggerOf(row: AutomationRow): RoutineTrigger {
  const common = { label: row.trigger_label, overlap: row.overlap };
  switch (row.trigger_kind) {
    case 'schedule':
      return {
        kind: 'schedule',
        ...common,
        cron: row.cron ?? '',
        tz: row.tz ?? '',
        missed: row.missed_policy,
        catchUpMax: row.catch_up_max,
      };
    case 'event':
      return known({
        kind: 'event',
        ...common,
        integrationId: row.event_source,
        ...(row.event_account_id === null ? {} : { accountId: row.event_account_id }),
        event: row.event_name,
        ...(row.event_scope === null ? {} : { scope: parsed(row.event_scope) }),
        delivery: row.event_delivery,
        filter: row.filter,
        payloadIsRequest: row.payload_is_request === 1,
      });
    case 'webhook':
      return {
        kind: 'webhook',
        ...common,
        scheme: row.webhook_scheme,
        filter: row.filter,
        payloadIsRequest: row.payload_is_request === 1,
      };
  }
}

/** The path in use now (L18 §3.1). A host that fires it polls at a pace of its own. */
function deliveryOf(ctx: AutomationsCtx, row: AutomationRow): Pick<Automation, 'eventDelivery'> {
  const trigger = row.trigger_kind === 'event' ? eventTriggerOf(row) : undefined;
  const host = ctx.elsewhere?.fires(row.id) ? row.host_id : null;
  const path = trigger && ctx.events.path?.(trigger, host === null ? 'desktop' : `host:${host}`);
  if (!path) return {};
  const { active, pollSeconds } = path;
  const known = pollSeconds !== undefined && host === null;
  return {
    eventDelivery: {
      mode: row.event_delivery,
      active,
      latencyKey: `automations.latency.${active === 'poll' ? 'poll' : 'instant'}`,
      ...(known ? { pollSeconds } : {}),
    },
  };
}

function definition(ctx: AutomationsCtx, row: AutomationRow) {
  // The column is empty while another place fires it.
  const next =
    row.enabled === 1 && ctx.elsewhere?.fires(row.id)
      ? ifReadable(() => nextRun(row, Math.max(ctx.clock.now(), row.last_scheduled_at ?? 0)), null)
      : row.next_run_at;
  const precheck = parsed<string[]>(row.precheck_argv);
  return known<Omit<Automation, 'id' | 'agentId' | 'prompt' | 'runs'>>({
    name: row.name,
    description: row.description,
    trigger: triggerOf(row),
    destination: {
      kind: row.owner_kind === 'agent' ? 'conversation' : row.destination_kind,
      label: row.destination_label,
      ...(row.destination_conversation_id === null
        ? {}
        : { conversationId: row.destination_conversation_id }),
    },
    enabled: row.enabled === 1,
    ...(row.paused_reason === null ? {} : { pausedReason: row.paused_reason }),
    ...(row.model_id === null ? {} : { modelId: row.model_id }),
    maxRunSeconds: row.max_run_seconds,
    maxRunsPerHour: row.max_runs_per_hour,
    skipIfUnchanged: row.skip_if_unchanged === 1,
    ...(precheck
      ? { precheck: { argv: precheck, ...(row.precheck_cwd ? { cwd: row.precheck_cwd } : {}) } }
      : {}),
    ...(row.host_id === null ? {} : { hostId: row.host_id }),
    runsOnHost: row.runs_on_host === 1,
    ...ctx.elsewhere?.view(row.id),
    ...deliveryOf(ctx, row),
    ...(next === null ? {} : { nextRunAt: toIso(next) }),
    createdAt: toIso(row.created_at),
    updatedAt: toIso(row.updated_at),
    author: row.author_kind,
    ...(row.author_run_id === null ? {} : { authorRunId: row.author_run_id }),
  });
}

function seconds(row: RunRow, now: number): number | null {
  if (row.started_at === null || row.status === 'skipped') return null;
  return Math.max(0, Math.floor(((row.ended_at ?? now) - row.started_at) / 1000));
}

export function runView(ctx: AutomationsCtx, row: RunRow): AutomationRun {
  const conversationId = row.session_id === null ? null : ctx.engine.conversationOf(row.session_id);
  return known({
    id: row.id,
    automationId: row.automation_id,
    cause: row.cause,
    status: row.status === 'prechecking' ? 'queued' : row.status,
    ...(row.skip_reason === null ? {} : { skipReason: row.skip_reason }),
    startedAt: toIso(row.started_at ?? row.created_at),
    endedAt: row.ended_at === null ? null : toIso(row.ended_at),
    durationSeconds: seconds(row, ctx.clock.now()),
    summary: row.summary ?? '',
    ...(row.missed_count === null ? {} : { missedCount: row.missed_count }),
    ...(row.error === null ? {} : { error: parsed(row.error) }),
    ...ctx.cost(row.id),
    origin: row.origin,
    ...(row.host_id === null ? {} : { hostId: row.host_id }),
    ...(row.dup_of_run_id === null ? {} : { duplicateOf: row.dup_of_run_id }),
    ...(row.run_id === null ? {} : { runId: row.run_id }),
    ...(row.session_id === null ? {} : { sessionId: row.session_id }),
    ...(conversationId === null ? {} : { conversationId }),
    ...(row.output_message_id === null ? {} : { outputMessageId: row.output_message_id }),
  });
}

export function recentRuns(ctx: AutomationsCtx, id: string, limit: number): AutomationRun[] {
  return ctx.db.conn
    .prepare<[string, number], RunRow>(
      `select * from automation_runs where automation_id = ?
        order by created_at desc, rowid desc limit ?`,
    )
    .all(id, limit)
    .map((row) => runView(ctx, row));
}

export function automationView(ctx: AutomationsCtx, row: AutomationRow, runs = 10): Automation {
  return {
    id: known<Automation['id']>(row.id),
    agentId: known<Automation['agentId']>(row.agent_id),
    prompt: row.prompt,
    runs: recentRuns(ctx, row.id, runs),
    ...definition(ctx, row),
  };
}

export function detailView(ctx: AutomationsCtx, row: AutomationRow): AutomationDetail {
  const { base, reachability } = ctx.listener.address();
  const { cron, tz } = row;
  return {
    ...automationView(ctx, row),
    ...(row.webhook_token === null
      ? {}
      : {
          webhook: {
            url: `${base}/hooks/${row.webhook_token}`,
            reachability,
            scheme: row.webhook_scheme,
            ...ctx.elsewhere?.webhook(row.id),
          },
        }),
    ...(cron === null || tz === null
      ? {}
      : { schedule: { next: ifReadable(() => preview(cron, tz, ctx.clock.now(), 5), []) } }),
  };
}

export function routineView(ctx: AutomationsCtx, row: AutomationRow): Routine {
  const last = ctx.db.conn
    .prepare(
      'select max(started_at) from automation_runs where automation_id = ? and started_at is not null',
    )
    .pluck()
    .get(row.id) as number | null;
  return {
    id: known<Routine['id']>(row.id),
    agentId: known<Routine['agentId']>(row.agent_id),
    instruction: row.prompt,
    ...(last === null ? {} : { lastRunAt: toIso(last) }),
    ...definition(ctx, row),
  };
}

export function preview(cron: string, tz: string, now: number, count: number): string[] {
  return occurrencesUntil(cron, tz, { after: now, until: now + YEARS, count }).map(({ at }) =>
    toIso(at),
  );
}
