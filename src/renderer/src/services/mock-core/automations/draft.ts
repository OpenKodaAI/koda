import type {
  AutomationDraft,
  AutomationPatch,
  Automation,
} from '@koda/contracts/entities/automations';
import type { RoutineTrigger, TriggerInput } from '@koda/contracts/entities/automation-trigger';
import { fail } from '../kernel';
import type { MockContext } from '../handlers/types';
import { fieldsOf } from './catalog';
import { assertSchedule } from './cron';
import { parseFilter } from './filter';
import { refuse } from './refuse';
import type { StoredAutomation } from './state';

/** From a draft or a patch to the fields it sets, checked in the order of the Core (L18 §2.1, §3.2). */

const LIMITS = { automations: 500, routines: 20, minRunSeconds: 120 } as const;

function triggerFrom(
  ctx: MockContext,
  trigger: TriggerInput,
  stored: RoutineTrigger | undefined,
): RoutineTrigger {
  const label = trigger.label ?? (stored?.kind === trigger.kind ? stored.label : '');
  switch (trigger.kind) {
    case 'schedule': {
      const before = stored?.kind === 'schedule' ? stored : undefined;
      assertSchedule(trigger.cron, trigger.tz, ctx.kernel.now());
      return {
        kind: 'schedule',
        label,
        cron: trigger.cron,
        tz: trigger.tz,
        missed: trigger.missed ?? before?.missed ?? 'run-once',
        catchUpMax: trigger.catchUpMax ?? before?.catchUpMax ?? 3,
        overlap: trigger.overlap ?? before?.overlap ?? 'skip',
      };
    }
    case 'event': {
      const before = stored?.kind === 'event' ? stored : undefined;
      const { source, event, accountId, scope } = trigger;
      const names = fieldsOf(source, event);
      if (!names) refuse('automation.unknown_event', { source, event });
      const filter = trigger.filter ?? before?.filter ?? '';
      parseFilter(filter, names);
      return {
        kind: 'event',
        label,
        integrationId: source,
        ...(accountId === undefined ? {} : { accountId }),
        event,
        ...(scope === undefined ? {} : { scope }),
        delivery: trigger.delivery ?? before?.delivery ?? 'auto',
        filter,
        payloadIsRequest: trigger.payloadIsRequest ?? before?.payloadIsRequest ?? false,
        overlap: trigger.overlap ?? before?.overlap ?? 'queue',
      };
    }
    case 'webhook': {
      const before = stored?.kind === 'webhook' ? stored : undefined;
      const filter = trigger.filter ?? before?.filter ?? '';
      parseFilter(filter);
      return {
        kind: 'webhook',
        label,
        scheme: trigger.scheme ?? before?.scheme ?? 'koda',
        filter,
        payloadIsRequest: trigger.payloadIsRequest ?? before?.payloadIsRequest ?? false,
        overlap: trigger.overlap ?? before?.overlap ?? 'queue',
      };
    }
  }
}

function assertAgent(ctx: MockContext, id: string): void {
  const agent = ctx.state.agents.find((row) => row.id === id);
  if (!agent) fail('automation.agent_missing');
  if (agent.state === 'archived') refuse('agent.archived', { id });
}

function destinationFrom(
  ctx: MockContext,
  { kind, label = '', conversationId }: NonNullable<AutomationDraft['destination']>,
): Automation['destination'] {
  if (conversationId !== undefined) {
    const chat = ctx.state.conversations.get(conversationId);
    if (!chat || chat.hidden || chat.origin === 'import')
      refuse('conversation.not_found', { id: conversationId });
  }
  return { kind, label, ...(conversationId === undefined ? {} : { conversationId }) };
}

/** What only an automation chooses. For a routine these are fixed (§1.1). */
function workspaceFields(ctx: MockContext, edit: AutomationPatch): Partial<StoredAutomation> {
  const max = Number(ctx.state.setting('guardrails.limits.unattendedWallMinutes')) * 60;
  if (edit.maxRunSeconds !== undefined && edit.maxRunSeconds > max)
    refuse('automation.max_time_range', { min: LIMITS.minRunSeconds, max });
  return {
    ...(edit.destination ? { destination: destinationFrom(ctx, edit.destination) } : {}),
    ...(edit.modelId === undefined ? {} : { modelId: edit.modelId ?? undefined }),
    ...(edit.maxRunSeconds === undefined ? {} : { maxRunSeconds: edit.maxRunSeconds }),
    ...(edit.skipIfUnchanged === undefined ? {} : { skipIfUnchanged: edit.skipIfUnchanged }),
  };
}

export function assertPrecheck(
  row: Partial<Pick<StoredAutomation, 'skipIfUnchanged' | 'precheck'>>,
): void {
  if (row.skipIfUnchanged && !row.precheck) fail('automation.precheck_invalid');
}

/** This computer is the absence of a host, as in the Core. */
const hostOf = (ctx: MockContext, id: AutomationPatch['hostId']) =>
  id && id !== 'hst_local' ? ctx.state.hosts.requireTarget(id).id : undefined;

export function fieldsFrom(
  ctx: MockContext,
  owner: StoredAutomation['owner'],
  edit: AutomationPatch,
  stored?: StoredAutomation,
): Partial<StoredAutomation> {
  if (edit.agentId !== undefined) assertAgent(ctx, edit.agentId);
  const fields: Partial<StoredAutomation> = {
    ...(edit.name === undefined ? {} : { name: edit.name.trim() }),
    ...(edit.description === undefined ? {} : { description: edit.description }),
    ...(edit.agentId === undefined ? {} : { agentId: edit.agentId }),
    ...(edit.prompt === undefined ? {} : { prompt: edit.prompt }),
    ...(edit.trigger === undefined
      ? {}
      : { trigger: triggerFrom(ctx, edit.trigger, stored?.trigger) }),
    ...(edit.maxRunsPerHour === undefined ? {} : { maxRunsPerHour: edit.maxRunsPerHour }),
    ...(edit.hostId === undefined ? {} : { hostId: hostOf(ctx, edit.hostId) }),
    ...(edit.precheck === undefined ? {} : { precheck: edit.precheck ?? undefined }),
    ...(owner === 'workspace' ? workspaceFields(ctx, edit) : {}),
  };
  assertPrecheck({ ...stored, ...fields });
  return fields;
}

export function assertRoom(
  ctx: MockContext,
  owner: StoredAutomation['owner'],
  agentId: string | null,
): void {
  const [count, limit] =
    owner === 'workspace'
      ? [ctx.state.automations.workspace().length, LIMITS.automations]
      : [ctx.state.automations.routines(agentId ?? '').length, LIMITS.routines];
  if (count >= limit) refuse('automation.limit_reached', { limit });
}
