import { useTranslation } from 'react-i18next';
import type { CoreTrigger } from '@/services';
import { useDates } from '@/shared/preferences';
import { eventKey } from '../lib/draft';
import { parseCron, scheduleChip } from '../lib/schedule';

/** Anything with a trigger: an automation, or an agent's routine. */
export interface Triggered {
  trigger: CoreTrigger;
}

/**
 * Localized chip text for an automation's or routine's trigger ("Weekdays 9:00 AM", "New GitHub
 * issue"). An event that has no name here shows the vendor's own.
 */
export function useTriggerLabel(): (automation: Triggered) => string {
  const { t } = useTranslation('automations');
  const dates = useDates();
  return ({ trigger }) => {
    if (trigger.kind === 'schedule')
      return scheduleChip(parseCron(trigger.cron, trigger.tz), t, dates);
    if (trigger.kind === 'event')
      return t(eventKey(trigger.integrationId, trigger.event), { defaultValue: trigger.event });
    return t('chip.webhook');
  };
}
