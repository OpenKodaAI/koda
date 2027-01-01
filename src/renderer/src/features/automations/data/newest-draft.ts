import { getDataLayer, readQuery } from '@/services';
import { draftFromAutomation, type AutomationDraft } from '../lib/draft';
import { automationInput, type AutomationDetail } from './use-automations';

/**
 * The row as the Core has it now, for a save. Without a connection a read would wait for ever, and
 * after a failed one the save itself says what is wrong: both go on with the row on the screen.
 */
export async function newestDraft(shown: AutomationDetail): Promise<AutomationDraft> {
  const row = getDataLayer().connection.isReady()
    ? await readQuery('automations.get', automationInput(shown.id)).catch(() => shown)
    : shown;
  return draftFromAutomation(row);
}
