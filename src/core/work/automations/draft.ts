import { AUTOMATION_LIMITS } from '@koda/contracts/entities/automations';
import type { KodaInputs } from '@koda/contracts/rpc';
import { KodaError } from '../../kernel';
import type { AutomationsCtx } from './context';
import { assertSchedule } from './cron';
import { parseFilter } from './filter';
import type { AutomationRow, Columns } from './rows';

/** From a client's draft or patch to the columns it sets, checked (L18 §2.1, §3.2). */

/** Ids arrive as checked strings (the contract's handlers do not brand them). */
type Inputs = KodaInputs['automations'];
export type DraftInput = Omit<Inputs['create'], 'idempotencyKey'>;
export type PatchInput = Inputs['update']['patch'];
type Trigger = DraftInput['trigger'];
type Fields = Omit<DraftInput, 'enabled' | 'confirmAuthor'>;
type Edit = { [K in keyof Fields]?: Fields[K] | undefined };
type Owner = AutomationRow['owner_kind'];
export type Definition = Columns<AutomationRow>;

const NO_SCHEDULE = { cron: null, tz: null } as const;
const NO_EVENT = {
  event_source: null,
  event_account_id: null,
  event_name: null,
  event_scope: null,
  event_delivery: 'auto',
} as const;

function outside(
  trigger: Extract<Trigger, { kind: 'event' | 'webhook' }>,
  before: AutomationRow | undefined,
  names: readonly string[] = [],
): Definition {
  const filter = trigger.filter ?? before?.filter ?? '';
  parseFilter(filter, names);
  return {
    filter,
    payload_is_request:
      trigger.payloadIsRequest === undefined
        ? (before?.payload_is_request ?? 0)
        : Number(trigger.payloadIsRequest),
  };
}

export function triggerColumns(
  ctx: AutomationsCtx,
  trigger: Trigger,
  stored: AutomationRow | undefined,
): Definition {
  // What the edit leaves out stays, as long as it is still the same kind of trigger.
  const before = stored?.trigger_kind === trigger.kind ? stored : undefined;
  const common = {
    trigger_kind: trigger.kind,
    trigger_label: trigger.label ?? before?.trigger_label ?? '',
    overlap: trigger.overlap ?? before?.overlap ?? (trigger.kind === 'schedule' ? 'skip' : 'queue'),
  } as const;
  switch (trigger.kind) {
    case 'schedule': {
      const { cron, tz } = trigger;
      assertSchedule(cron, tz, ctx.clock.now());
      return {
        ...common,
        ...NO_EVENT,
        cron,
        tz,
        missed_policy: trigger.missed ?? before?.missed_policy ?? 'run-once',
        catch_up_max: trigger.catchUpMax ?? before?.catch_up_max ?? 3,
        filter: '',
        payload_is_request: 0,
      };
    }
    case 'event': {
      const { source, event, scope, accountId } = trigger;
      if (!ctx.events.knows(source, event))
        throw new KodaError('automation.unknown_event', { params: { source, event } });
      return {
        ...common,
        ...NO_SCHEDULE,
        ...outside(trigger, before, ctx.events.fields?.(source, event)),
        event_source: source,
        event_account_id: accountId ?? null,
        event_name: event,
        event_scope: scope ? JSON.stringify(scope) : null,
        event_delivery: trigger.delivery ?? before?.event_delivery ?? 'auto',
      };
    }
    case 'webhook':
      return {
        ...common,
        ...NO_SCHEDULE,
        ...NO_EVENT,
        ...outside(trigger, before),
        webhook_scheme: trigger.scheme ?? before?.webhook_scheme ?? 'koda',
      };
  }
}

function assertAgent(ctx: AutomationsCtx, id: string): void {
  const agent = ctx.agents.get(id);
  if (!agent) throw new KodaError('automation.agent_missing');
  if (agent.state === 'archived') throw new KodaError('agent.archived', { params: { id } });
}

function assertRunTime(ctx: AutomationsCtx, seconds: number): void {
  const max = ctx.settings.unattendedSeconds();
  if (seconds > max)
    throw new KodaError('automation.max_time_range', {
      params: { min: AUTOMATION_LIMITS.minRunSeconds, max },
    });
}

function destinationColumns(
  ctx: AutomationsCtx,
  { kind, label = '', conversationId }: NonNullable<Fields['destination']>,
): Definition {
  if (conversationId !== undefined && !ctx.engine.canReceive(conversationId))
    throw new KodaError('conversation.not_found', { params: { id: conversationId } });
  return {
    destination_kind: kind,
    destination_label: label,
    destination_conversation_id: conversationId ?? null,
  };
}

/** What only an automation chooses. For a routine these are fixed (§1.1). */
function workspaceColumns(ctx: AutomationsCtx, edit: Edit): Definition {
  if (edit.maxRunSeconds !== undefined) assertRunTime(ctx, edit.maxRunSeconds);
  return {
    ...(edit.destination === undefined ? {} : destinationColumns(ctx, edit.destination)),
    ...(edit.modelId === undefined ? {} : { model_id: edit.modelId }),
    ...(edit.maxRunSeconds === undefined ? {} : { max_run_seconds: edit.maxRunSeconds }),
    ...(edit.skipIfUnchanged === undefined
      ? {}
      : { skip_if_unchanged: Number(edit.skipIfUnchanged) }),
  };
}

export function precheckColumns(precheck: { argv: string[]; cwd?: string | undefined } | null) {
  return {
    precheck_argv: precheck ? JSON.stringify(precheck.argv) : null,
    precheck_cwd: precheck?.cwd ?? null,
  };
}

/** `skip if unchanged` compares the output of a precheck, so it needs one (§4.2). */
export function assertPrecheck(row: Definition): void {
  if (row.skip_if_unchanged === 1 && !row.precheck_argv)
    throw new KodaError('automation.precheck_invalid');
}

export function columnsOf(
  ctx: AutomationsCtx,
  owner: Owner,
  edit: DraftInput | PatchInput,
  stored?: AutomationRow,
): Definition {
  if (edit.agentId !== undefined) assertAgent(ctx, edit.agentId);
  const columns: Definition = {
    ...(edit.name === undefined ? {} : { name: edit.name }),
    ...(edit.description === undefined ? {} : { description: edit.description }),
    ...(edit.agentId === undefined ? {} : { agent_id: edit.agentId }),
    ...(edit.prompt === undefined ? {} : { prompt: edit.prompt }),
    ...(edit.trigger === undefined ? {} : triggerColumns(ctx, edit.trigger, stored)),
    ...(edit.maxRunsPerHour === undefined ? {} : { max_runs_per_hour: edit.maxRunsPerHour }),
    ...(edit.hostId === undefined
      ? {}
      : { host_id: edit.hostId === 'hst_local' ? null : edit.hostId }),
    ...(edit.precheck === undefined ? {} : precheckColumns(edit.precheck)),
    ...(owner === 'workspace' ? workspaceColumns(ctx, edit) : {}),
  };
  assertPrecheck({ ...stored, ...columns });
  return columns;
}
