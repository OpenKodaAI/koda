import { useTranslation } from 'react-i18next';
import { Button, Dialog, toast } from '@/design-system/primitives';
import { useCommand, type DeviceView } from '@/services';
import { translateMessage } from '@/shared/i18n/translate-message';
import { DeviceEditDialog } from './DeviceEditDialog';
import type { DeviceAction } from './DeviceRow';

export interface DeviceAsk {
  action: DeviceAction;
  id: string;
  open: boolean;
}
export interface DeviceDialogsProps {
  ask: DeviceAsk | undefined;
  device: DeviceView | undefined;
  onClose: () => void;
}

/** The dialog of the action that was picked in the menu of a device. */
export function DeviceDialogs({ ask, device, onClose }: DeviceDialogsProps) {
  if (!ask || !device) return null;
  if (ask.action === 'revoke' || ask.action === 'register' || ask.action === 'clear')
    return (
      <AskDialog
        key={`${ask.action}-${device.id}`}
        what={ask.action}
        device={device}
        open={ask.open}
        onClose={onClose}
      />
    );
  return ask.open ? (
    <DeviceEditDialog key={device.id} what={ask.action} device={device} onClose={onClose} />
  ) : null;
}

/** Revoke, take the biometrics back, or open the five minutes in which a device can set them up. */
function AskDialog({
  what,
  device,
  open,
  onClose,
}: {
  what: 'revoke' | 'register' | 'clear';
  device: DeviceView;
  open: boolean;
  onClose: () => void;
}) {
  const { t } = useTranslation('remote');
  const revoke = useCommand('remote.devices.revoke');
  const register = useCommand('remote.devices.allowWebauthnRegistration');
  const clear = useCommand('remote.devices.clearWebauthn');
  const command = { revoke, register, clear }[what];
  const { name } = device;
  const confirm = async () => {
    if (!(await command.run({ id: device.id as `dev_${string}` }))) return;
    toast({ tone: 'success', title: t(`ask.${what}Done`, { name }) });
    onClose();
  };
  return (
    <Dialog
      open={open}
      onOpenChange={onClose}
      size="sm"
      busy={command.state === 'pending'}
      title={t(`ask.${what}Title`, { name })}
      description={t(`ask.${what}Text`)}
      closeLabel={t('common:actions.close')}
      footer={
        <>
          <Button variant="ghost" onClick={onClose}>
            {t('common:actions.cancel')}
          </Button>
          <Button
            variant={what === 'register' ? 'primary' : 'danger'}
            loading={command.state === 'pending'}
            onClick={() => void confirm()}
          >
            {t(`ask.${what}`)}
          </Button>
        </>
      }
    >
      {command.error ? (
        <p role="alert" className="text-xs text-danger">
          {translateMessage(command.error.messageRef)}
        </p>
      ) : null}
    </Dialog>
  );
}
