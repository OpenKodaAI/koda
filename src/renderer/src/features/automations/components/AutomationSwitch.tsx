import { useTranslation } from 'react-i18next';
import { Switch } from '@/design-system/primitives';
import { ON_THIS_COMPUTER, type CoreAutomation } from '@/services';
import { useAutomationCommands } from '../data/use-automation-commands';

export interface AutomationSwitchProps {
  automation: Pick<CoreAutomation, 'id' | 'name' | 'agentId' | 'enabled' | 'pausedReason'>;
  /** The screen shows what an import brought, so the person has read it (L18 §4.1). */
  reviewed?: boolean;
  className?: string;
}

/** Enable/pause toggle; the row changes at once and goes back when the Core refuses. */
export function AutomationSwitch({
  automation,
  reviewed = false,
  className,
}: AutomationSwitchProps) {
  const { t } = useTranslation('automations');
  const { setEnabled } = useAutomationCommands();
  const { enabled, pausedReason } = automation;
  // Text that came with an import, or that an agent wrote, is turned on by somebody who read it.
  const needsRead = pausedReason === 'needs-confirmation';
  const needsReview = pausedReason === 'import' && !(reviewed && ON_THIS_COMPUTER);
  return (
    <Switch
      size="sm"
      checked={enabled}
      disabled={!enabled && (needsRead || needsReview)}
      aria-label={t('row.enable', { name: automation.name })}
      className={className}
      onCheckedChange={(next) => void setEnabled(automation, next)}
    />
  );
}
