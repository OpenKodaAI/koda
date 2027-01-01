import { useTranslation } from 'react-i18next';
import { ConfirmDialog } from '@/design-system/primitives';
import { useHostName } from '@/features/hosts';
import { runCommand, type HostInstall } from '@/services';
import { neverArrived } from '../../lib/host-install';

export interface TakeOverDialogProps {
  /** The automation or routine, and what is known of it on its host. */
  automation: { id: string; name: string; hostId: string } & Pick<
    HostInstall,
    'revInstalled' | 'state'
  >;
  open: boolean;
  onOpenChange: (open: boolean) => void;
}

/**
 * This computer starts the automation again without waiting for the host (L24b §4.8). Until the host
 * hears of it both can fire, so the person reads that first.
 */
export function TakeOverDialog({ automation, open, onOpenChange }: TakeOverDialogProps) {
  const { t } = useTranslation('automations');
  const nameOf = useHostName();
  const { id, name } = automation;
  const automationId = id as `aut_${string}`;
  const host = nameOf(automation.hostId);
  const never = neverArrived(automation);
  return (
    <ConfirmDialog
      open={open}
      onOpenChange={onOpenChange}
      tone="neutral"
      title={t('takeOver.title', { name })}
      description={t(never ? 'takeOver.never' : 'force_takeover_risk', { host })}
      confirmLabel={t(never ? 'host.runHere' : 'host.takeOver')}
      cancelLabel={t('common:actions.cancel')}
      onConfirm={() =>
        runCommand('hosts.takeOverAutomation', { automationId, ack: true }).then(
          () => undefined,
          () => undefined,
        )
      }
    />
  );
}
