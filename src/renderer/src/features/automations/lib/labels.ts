import type { TFunction } from 'i18next';
import type { Dates } from '@/shared/lib/dates';
import type { AutomationDraft } from './draft';
import { eventKey } from './draft';
import { scheduleChip } from './schedule';

/** Trigger chip text for a draft, in whatever language `t` speaks. */
export function triggerLabelFor(draft: AutomationDraft, t: TFunction, dates: Dates): string {
  if (draft.triggerKind === 'schedule') return scheduleChip(draft.schedule, t, dates);
  if (draft.triggerKind === 'event')
    return t(eventKey(draft.event.source, draft.event.event), { defaultValue: draft.event.event });
  return t('automations:chip.webhook');
}
