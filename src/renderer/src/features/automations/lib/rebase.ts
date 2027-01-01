import type { AutomationPatchInput } from '@/services';
import { toPatch, type AutomationDraft } from './draft';

type Trigger = Pick<AutomationDraft, 'triggerKind' | 'schedule' | 'event' | 'webhook'>;

const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);

/** Fields that say one thing together: half of each side would be a value that nobody chose. */
const TIME = ['preset', 'hour', 'minute', 'days', 'cron'] as const;
const PLACE = ['scopeKind', 'scopeIds', 'query'] as const;
const SOURCE = ['source', 'accountId', 'event', ...PLACE, 'delivery'] as const;

/** `onto` with the fields of `draft` that differ from `from`; a unit goes as a whole. */
function lay<T extends object>(
  from: T,
  draft: T,
  onto: T,
  units: readonly (readonly (keyof T)[])[] = [],
): T {
  const grouped = new Set(units.flat());
  const single = (Object.keys(onto) as (keyof T)[]).filter((key) => !grouped.has(key));
  const result = { ...onto };
  for (const unit of [...units, ...single.map((key) => [key] as const)])
    if (unit.some((key) => !same(from[key], draft[key])))
      for (const key of unit) result[key] = draft[key];
  return result;
}

const triggerOf = ({ triggerKind, schedule, event, webhook }: AutomationDraft): Trigger => ({
  triggerKind,
  schedule,
  event,
  webhook,
});

const triggerChanged = (from: AutomationDraft, draft: AutomationDraft) =>
  !same(triggerOf(from), triggerOf(draft));

function rebaseTrigger(from: AutomationDraft, draft: AutomationDraft, onto: AutomationDraft) {
  if (!triggerChanged(from, draft)) return triggerOf(onto);
  // The fields of one kind mean nothing to another: the kind that this person has goes whole.
  if (draft.triggerKind !== onto.triggerKind) return triggerOf(draft);
  // An event belongs to its service and account, and what is watched to both.
  const moved = [draft, onto].some(
    ({ event }) =>
      event.source !== from.event.source ||
      event.accountId !== from.event.accountId ||
      event.scopeKind !== from.event.scopeKind,
  );
  return {
    triggerKind: draft.triggerKind,
    schedule: lay(from.schedule, draft.schedule, onto.schedule, [TIME]),
    event: lay(from.event, draft.event, onto.event, moved ? [SOURCE] : []),
    webhook: lay(from.webhook, draft.webhook, onto.webhook),
  };
}

/** What this person changed since `from`, field by field, laid over `onto`. */
export function rebaseDraft(
  from: AutomationDraft,
  draft: AutomationDraft,
  onto: AutomationDraft,
): AutomationDraft {
  return { ...lay(from, draft, onto), ...rebaseTrigger(from, draft, onto) };
}

export interface PreparedSave {
  newest: AutomationDraft;
  /** The draft over the newest row. */
  draft: AutomationDraft;
  /** Undefined when the trigger is of another kind now, which a person has to see first. */
  patch: AutomationPatchInput | undefined;
}

/**
 * What a save sends. The contract takes a trigger as a whole, so the fields of it that this person
 * did not touch come from the newest row and not from the one that the form was opened on.
 */
export function prepareSave(
  base: AutomationDraft,
  draft: AutomationDraft,
  newest: AutomationDraft,
  labelOf: (draft: AutomationDraft) => string,
): PreparedSave {
  const rebased = rebaseDraft(base, draft, newest);
  const replaced = newest.triggerKind !== base.triggerKind && triggerChanged(base, draft);
  return {
    newest,
    draft: rebased,
    patch:
      replaced && newest.triggerKind !== draft.triggerKind
        ? undefined
        : toPatch(newest, rebased, labelOf(rebased)),
  };
}
