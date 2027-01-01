import { useId } from 'react';
import { useTranslation } from 'react-i18next';
import { Dialog, toast } from '@/design-system/primitives';
import { useCommand } from '@/services';
import { DialogActions } from '../safety/DialogActions';
import { NewPassphraseFields, useNewPassphrase } from './new-passphrase';
import { VaultError } from './vault-error';

/** The passphrase that opens the vault when this computer no longer can (L03 §5.2). */
export function RecoveryDialog({ isSet, onClose }: { isSet: boolean; onClose: () => void }) {
  const { t } = useTranslation('settings');
  const form = useId();
  const set = useCommand('vault.setRecoveryPassphrase');
  const draft = useNewPassphrase();
  const busy = set.state === 'pending';
  const submit = async () => {
    const passphrase = draft.take();
    if (busy || passphrase === undefined || !(await set.run({ passphrase }))) return;
    toast({ title: t('vault.recoverySaved'), tone: 'success' });
    onClose();
  };
  return (
    <Dialog
      open
      busy={busy}
      onOpenChange={(open) => (open ? undefined : onClose())}
      title={t(isSet ? 'vault.changeRecovery' : 'vault.setRecovery')}
      description={t('vault.recoveryHint')}
      closeLabel={t('common:actions.close')}
      footer={
        <DialogActions
          form={form}
          label={t('common:actions.save')}
          pending={busy}
          onCancel={onClose}
        />
      }
    >
      <form
        id={form}
        className="flex flex-col gap-4"
        onSubmit={(event) => {
          event.preventDefault();
          void submit();
        }}
      >
        <NewPassphraseFields draft={draft} />
        <VaultError error={set.error} />
      </form>
    </Dialog>
  );
}
