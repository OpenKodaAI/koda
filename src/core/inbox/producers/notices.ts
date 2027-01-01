import { splitModelId } from '@koda/contracts/entities/model';
import type { NewInboxItem } from '../item-input';
import type { ConsumedEvent, NOTICE_EVENTS } from './events';
import type { InboxConsumerDeps } from './ports';

type NoticeEvent = Extract<ConsumedEvent, { name: (typeof NOTICE_EVENTS)[number] }>;
type Of<N extends NoticeEvent['name']> = Extract<NoticeEvent, { name: N }>;
type Item = Omit<NewInboxItem, 'eventSeq' | 'at'>;
type Sources = InboxConsumerDeps['sources'];

/** The agent that is a part of the period, for a budget that every agent has (L09 §5.10). */
function spender(sources: Sources, scope: string, periodKey: string): string | null {
  if (scope === 'run') return sources.run(periodKey)?.agentId ?? null;
  return /:(agt_\w+)$/.exec(periodKey)?.[1] ?? null;
}

/** Two agents near the same limit are two pieces of news (R4721). */
const budgetKey = (scope: string, about: string | null) =>
  about === null ? `budget:${scope}` : `budget:${scope}:${about}`;

function warned(sources: Sources, { payload }: Of<'budget.warned'>): Item | undefined {
  const row = sources.budget(payload.budgetId);
  if (!row) return;
  const { scope } = row;
  const agentId =
    scope === 'workspace-month'
      ? null
      : (row.agentId ?? spender(sources, scope, payload.periodKey));
  const name = agentId === null ? undefined : sources.agentName(agentId);
  if (scope !== 'workspace-month' && name === undefined) return;
  return {
    kind: 'notice',
    titleKey: `inbox.budget_warned.${scope}`,
    titleParams: { scope, ...(name === undefined ? {} : { agent: name }) },
    coalesceKey: budgetKey(scope, scope === 'run' ? payload.periodKey : agentId),
    href: '/reports',
    ...(agentId === null ? {} : { agentId }),
  };
}

/** The summary of a scope. A run that used up its own budget is on hold and says so itself. */
function reached(sources: Sources, { payload }: Of<'budget.exceeded'>): Item | undefined {
  const { scope } = payload;
  if (scope === 'run') return;
  const agentId = scope === 'agent-day' ? (payload.agentId ?? null) : null;
  const name = agentId === null ? undefined : sources.agentName(agentId);
  if (scope === 'agent-day' && name === undefined) return;
  return {
    kind: 'failed',
    variant: 'budget',
    titleKey: `inbox.budget_reached.${scope}`,
    titleParams: { scope, ...(name === undefined ? {} : { agent: name }) },
    coalesceKey: budgetKey(scope, agentId),
    href: '/reports',
    ...(agentId === null ? {} : { agentId }),
  };
}

function limit(sources: Sources, { payload }: Of<'usage_alert.triggered'>): Item | undefined {
  const { providerId, windowKey, used } = payload;
  const provider = sources.providerName(providerId);
  if (provider === undefined) return;
  return {
    kind: 'notice',
    titleKey: 'inbox.usage_alert',
    titleParams: { provider, percent: Math.round(used * 100) },
    coalesceKey: `usage:${providerId}:${windowKey}`,
    href: '/providers',
  };
}

/** Only a change that nobody chose is news: the model that had the role cannot be used any more. */
function defaults(
  sources: Sources,
  { payload }: Of<'provider.defaults_changed'>,
): Item | undefined {
  const { role, fromModelId, toModelId } = payload;
  if (fromModelId === null || sources.model(fromModelId)?.usable) return;
  // The models of a removed connection went with it. The end of the id is the vendor's own name.
  const nameOf = (id: string) => sources.model(id)?.name ?? splitModelId(id)?.slug ?? id;
  const common = {
    kind: 'notice',
    coalesceKey: `providers:defaults:${role}`,
    href: '/providers',
  } as const;
  const from = nameOf(fromModelId);
  return toModelId === null
    ? { ...common, titleKey: `inbox.defaults_cleared.${role}`, titleParams: { role, from } }
    : {
        ...common,
        titleKey: `inbox.defaults_changed.${role}`,
        titleParams: { role, from, to: nameOf(toModelId) },
      };
}

function skill(
  sources: Sources,
  { payload }: Of<'skill.external_edit_detected'>,
): Item | undefined {
  const { skillId, agentId } = payload;
  const name = sources.skillName(skillId);
  if (name === undefined) return;
  const agent = agentId === undefined ? undefined : sources.agentName(agentId);
  return {
    kind: 'notice',
    titleKey: 'inbox.skill_external_edit',
    titleParams: { skill: name, ...(agent === undefined ? {} : { agent }) },
    coalesceKey: `skill:${skillId}`,
    // The skill shows the changes and asks what to do with them (L12 §5.6, R5598).
    href: `/agents/skills?skill=${skillId}`,
    ...(agentId !== undefined && agent !== undefined ? { agentId } : {}),
  };
}

/** The items that ask for nothing: they tell what happened on its own (L25 §5.2, AC 21). */
export function noticeOf(sources: Sources, event: NoticeEvent): Item | undefined {
  switch (event.name) {
    case 'budget.warned':
      return warned(sources, event);
    case 'budget.exceeded':
      return reached(sources, event);
    case 'usage_alert.triggered':
      return limit(sources, event);
    case 'provider.defaults_changed':
      return defaults(sources, event);
    case 'skill.external_edit_detected':
      return skill(sources, event);
  }
}
