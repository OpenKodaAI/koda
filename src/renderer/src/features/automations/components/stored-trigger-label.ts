import { i18n } from '@/shared/i18n';
import { createDates } from '@/shared/lib/dates';
import type { AutomationDraft } from '../lib/draft';
import { triggerLabelFor } from '../lib/labels';

/** The plain-English trigger label stored on the automation (the UI localizes on display). */
export function storedTriggerLabel(draft: AutomationDraft): string {
  return triggerLabelFor(draft, i18n.getFixedT('en'), createDates({ locale: 'en' })).slice(0, 80);
}
