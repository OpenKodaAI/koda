import { useTranslation } from 'react-i18next';
import { Button, Dialog, toast } from '@/design-system/primitives';
import { useCommand, type HostDetailView } from '@/services';
import { translateMessage } from '@/shared/i18n/translate-message';

/** Ends "Run on its own". A host that is away hears it later, and the dialog says so (§5.33.10). */
export function TurnOffDialog({ host, onClose }: { host: HostDetailView; onClose: () => void }) {
  const { t } = useTranslation('hosts');
  const command = useCommand('hosts.setAutonomy');
  const away = host.status !== 'online';
  const { name } = host;
  const confirm = async () => {
    if (!(await command.run({ id: host.id as `hst_${string}`, enabled: false }))) return;
    toast({
      tone: away ? 'warning' : 'success',
      title: t(away ? 'autonomy.offOwed' : 'autonomy.offDone', { name }),
    });
    onClose();
  };
  return (
    <Dialog
      open
      onOpenChange={onClose}
      size="sm"
      busy={command.state === 'pending'}
      title={t('autonomy.offTitle', { name })}
      description={t(away ? 'autonomy.offTextAway' : 'autonomy.offText', { name })}
      closeLabel={t('common:actions.close')}
      footer={
        <>
          <Button variant="ghost" onClick={onClose}>
            {t('common:actions.cancel')}
          </Button>
          <Button
            variant="danger"
            loading={command.state === 'pending'}
            onClick={() => void confirm()}
          >
            {t('autonomy.turnOff')}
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
