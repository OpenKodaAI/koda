import type {
  AutomationDraftInput,
  AutomationPatchInput,
  CoreAutomation,
  CoreTrigger,
  EventDelivery,
  EventScopeKind,
  HookScheme,
  TriggerInput,
} from '@/services';
import { LOCAL_HOST } from '@/features/hosts';
import { joinArgs, splitArgs } from './args';
import { normalizeSkillTokens } from './prompt-tokens';
import { localTimezone, parseCron, toCron, type ScheduleSpec } from './schedule';

export type TriggerKind = CoreTrigger['kind'];
export type DestinationKind = CoreAutomation['destination']['kind'];
export type MissedPolicy = 'skip' | 'run-once' | 'catch-up';
export type OverlapPolicy = 'skip' | 'queue';

/** i18n key of an event's human label. Unknown events show the vendor's own name. */
export const eventKey = (source: string, event: string) =>
  `automations:events.${source}.${event.replace(/[.:]/g, '_')}`;

export const promptVariables = [
  '{{date}}',
  '{{time}}',
  '{{last_run}}',
  '{{event}}',
  '{{event.title}}',
  '{{event.url}}',
  '{{event.author}}',
  '{{precheck}}',
];

/** What the form edits. Ids are the Core's; `''` is "not chosen". */
export interface AutomationDraft {
  name: string;
  description: string;
  agentId: string;
  prompt: string;
  triggerKind: TriggerKind;
  schedule: ScheduleSpec & { missed: MissedPolicy; catchUpMax: number; overlap: OverlapPolicy };
  event: {
    source: string;
    /** `''` = the default account of the service. */
    accountId: string;
    event: string;
    scopeKind: EventScopeKind | null;
    /** None = every resource of that kind. */
    scopeIds: string[];
    query: string;
    delivery: EventDelivery;
    filter: string;
    payloadIsRequest: boolean;
    overlap: OverlapPolicy;
  };
  webhook: {
    scheme: HookScheme;
    filter: string;
    payloadIsRequest: boolean;
    overlap: OverlapPolicy;
  };
  destination: { kind: DestinationKind; conversationId: string; label: string };
  /** `hst_local` = this computer. */
  hostId: string;
  /** `''` = the agent's own model. */
  modelId: string;
  maxMinutes: number;
  maxRunsPerHour: number;
  skipIfUnchanged: boolean;
  /** The command line of "Check before running" and its folder. */
  precheck: string;
  precheckCwd: string;
}

/** The values of L18 §2.1 and §3.2 that the Core uses when a draft leaves a field out. */
export function blankDraft(agentId: string): AutomationDraft {
  return {
    name: '',
    description: '',
    agentId,
    prompt: '',
    triggerKind: 'schedule',
    schedule: {
      ...parseCron('0 9 * * 1-5', localTimezone()),
      missed: 'run-once',
      catchUpMax: 3,
      overlap: 'skip',
    },
    event: {
      source: 'github',
      accountId: '',
      event: 'issues.opened',
      scopeKind: 'repository',
      scopeIds: [],
      query: '',
      delivery: 'auto',
      filter: '',
      payloadIsRequest: false,
      overlap: 'queue',
    },
    webhook: { scheme: 'koda', filter: '', payloadIsRequest: false, overlap: 'queue' },
    destination: { kind: 'inbox', conversationId: '', label: '' },
    hostId: LOCAL_HOST,
    modelId: '',
    maxMinutes: 10,
    maxRunsPerHour: 20,
    skipIfUnchanged: false,
    precheck: '',
    precheckCwd: '',
  };
}

type Definition = Omit<CoreAutomation, 'id' | 'runs'>;

function triggerDraft(trigger: CoreTrigger, base: AutomationDraft): Partial<AutomationDraft> {
  if (trigger.kind === 'schedule') {
    const { cron, tz, missed, catchUpMax, overlap } = trigger;
    return { schedule: { ...parseCron(cron, tz), missed, catchUpMax, overlap } };
  }
  const { filter, payloadIsRequest, overlap } = trigger;
  if (trigger.kind === 'webhook')
    return { webhook: { scheme: trigger.scheme, filter, payloadIsRequest, overlap } };
  return {
    event: {
      ...base.event,
      source: trigger.integrationId,
      accountId: trigger.accountId ?? '',
      event: trigger.event,
      scopeKind: trigger.scope?.kind ?? null,
      scopeIds: trigger.scope?.ids ?? [],
      query: trigger.scope?.query ?? '',
      delivery: trigger.delivery,
      filter,
      payloadIsRequest,
      overlap,
    },
  };
}

export function draftFromAutomation(row: Definition): AutomationDraft {
  const base = blankDraft(row.agentId ?? '');
  return {
    ...base,
    name: row.name,
    description: row.description,
    prompt: normalizeSkillTokens(row.prompt),
    triggerKind: row.trigger.kind,
    ...triggerDraft(row.trigger, base),
    destination: {
      kind: row.destination.kind,
      conversationId: row.destination.conversationId ?? '',
      label: row.destination.label,
    },
    hostId: row.hostId ?? LOCAL_HOST,
    modelId: row.modelId ?? '',
    maxMinutes: row.maxRunSeconds / 60,
    maxRunsPerHour: row.maxRunsPerHour,
    skipIfUnchanged: row.skipIfUnchanged,
    precheck: row.precheck ? joinArgs(row.precheck.argv) : '',
    precheckCwd: row.precheck?.cwd ?? '',
  };
}

const filled = <K extends string>(key: K, text: string) =>
  text.trim() ? ({ [key]: text.trim() } as Record<K, string>) : {};

function toTrigger(draft: AutomationDraft, label: string): TriggerInput {
  // `payloadIsRequest: true` needs this computer (§3.2), so a draft names it only when it is on.
  const request = (on: boolean) => (on ? { payloadIsRequest: true } : {});
  if (draft.triggerKind === 'schedule') {
    const { missed, catchUpMax, overlap, timezone } = draft.schedule;
    const cron = toCron(draft.schedule);
    return { kind: 'schedule', label, cron, tz: timezone, missed, catchUpMax, overlap };
  }
  if (draft.triggerKind === 'webhook') {
    const { scheme, filter, overlap, payloadIsRequest } = draft.webhook;
    return {
      kind: 'webhook',
      label,
      scheme,
      overlap,
      ...filled('filter', filter),
      ...request(payloadIsRequest),
    };
  }
  const { source, accountId, event, scopeKind, scopeIds, query, delivery, filter, overlap } =
    draft.event;
  const scoped = scopeKind !== null && (scopeIds.length > 0 || query.trim() !== '');
  return {
    kind: 'event',
    label,
    source,
    event,
    delivery,
    overlap,
    ...(accountId ? { accountId: accountId as `acc_${string}` } : {}),
    ...(scoped ? { scope: { kind: scopeKind, ids: scopeIds, ...filled('query', query) } } : {}),
    ...filled('filter', filter),
    ...request(draft.event.payloadIsRequest),
  } as TriggerInput;
}

type Sections = Required<Omit<AutomationPatchInput, 'resetHandoff' | 'confirmAuthor'>>;

/** The draft as the contract says it, section by section. */
function sections(draft: AutomationDraft, label: string): Sections {
  const { kind, conversationId, label: place } = draft.destination;
  const argv = splitArgs(draft.precheck);
  return {
    name: draft.name.trim(),
    description: draft.description,
    agentId: draft.agentId as `agt_${string}`,
    prompt: draft.prompt,
    trigger: toTrigger(draft, label),
    destination: {
      kind,
      label: place,
      ...(kind === 'conversation' ? { conversationId: conversationId as `cnv_${string}` } : {}),
    },
    hostId: draft.hostId as `hst_${string}`,
    modelId: draft.modelId || null,
    maxRunSeconds: Math.round(draft.maxMinutes * 60),
    maxRunsPerHour: draft.maxRunsPerHour,
    skipIfUnchanged: draft.skipIfUnchanged,
    precheck: argv.length > 0 ? { argv, ...filled('cwd', draft.precheckCwd) } : null,
  };
}

export function toCreate(draft: AutomationDraft, label: string): AutomationDraftInput {
  const { precheck, hostId, ...rest } = sections(draft, label);
  return {
    ...rest,
    ...(hostId === LOCAL_HOST ? {} : { hostId }),
    ...(precheck === null ? {} : { precheck }),
  };
}

/**
 * Only what changed. A field that names a program or a payload as the instruction makes the whole
 * call local-only, so a device that renames an automation must not send it back (§3.2).
 */
export function toPatch(
  saved: AutomationDraft,
  draft: AutomationDraft,
  label: string,
): AutomationPatchInput {
  const before = sections(saved, label);
  return Object.fromEntries(
    Object.entries(sections(draft, label)).filter(
      ([key, value]) => JSON.stringify(value) !== JSON.stringify(before[key as keyof Sections]),
    ),
  );
}

export function sameDraft(a: AutomationDraft, b: AutomationDraft): boolean {
  return Object.keys(toPatch(a, b, '')).length === 0;
}

/** What stops a draft from being saved, as the key of its message. */
export function draftProblem(draft: AutomationDraft): string | null {
  if (!draft.name.trim()) return 'form.problem.name';
  if (!draft.agentId) return 'form.problem.agent';
  if (!draft.prompt.trim()) return 'form.problem.prompt';
  if (draft.destination.kind === 'conversation' && !draft.destination.conversationId)
    return 'form.problem.conversation';
  const { preset, days } = draft.schedule;
  if (draft.triggerKind === 'schedule' && preset === 'custom' && days.length === 0)
    return 'sentence.noDays';
  if (draft.skipIfUnchanged && !draft.precheck.trim()) return 'form.problem.precheck';
  return null;
}

/** Values that keep `{{…}}` prompt variables literal when a prompt comes from the locale. */
export const literalVariables = {
  date: '{{date}}',
  time: '{{time}}',
  last_run: '{{last_run}}',
  payload: '{{event}}',
  event: { title: '{{event.title}}', url: '{{event.url}}', author: '{{event.author}}' },
};
