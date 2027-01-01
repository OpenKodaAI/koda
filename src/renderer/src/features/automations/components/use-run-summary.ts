import { useTranslation } from 'react-i18next';
import type { CoreAutomationRun } from '@/services';
import { translateMessage } from '@/shared/i18n/translate-message';

/**
 * One line that says how a run ended. A skipped or failed run has no text of its own: the reason
 * is a code, worded here (L18 §9). The text of a run is model text and stays plain.
 */
export function useRunSummary(): (run: CoreAutomationRun) => string {
  const { t } = useTranslation('automations');
  return (run) => {
    if (run.status === 'queued') return t('run.queued');
    if (run.status === 'running') return t('run.running');
    if (run.skipReason) return t(`skip.${run.skipReason}`, { count: run.missedCount ?? 1 });
    if (run.error) return translateMessage({ key: run.error.code, ...params(run.error) });
    return run.summary || t(run.status === 'cancelled' ? 'run.cancelled' : 'run.noText');
  };
}

const params = ({ params: values }: NonNullable<CoreAutomationRun['error']>) =>
  values ? { params: values } : {};
