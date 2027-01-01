import { useId, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Checkbox, Dialog, toast } from '@/design-system/primitives';
import { useCommand } from '@/services';
import { DialogActions } from '../safety/DialogActions';
import { PassphraseField } from './new-passphrase';
import type { VaultStatus } from './UnlockVault';
import { VaultError } from './vault-error';

/**
 * A new data key, with everything sealed again under it (L03 §5.2). The new key takes the wraps of
 * the old one, so the dialog asks for the passphrases that make them, or for leaving recovery out.
 */
export function RekeyDialog({ status, onClose }: { status: VaultStatus; onClose: () => void }) {
  const { t } = useTranslation('settings');
  const form = useId();
  const rekey = useCommand('vault.rekey');
  const [passphrase, setPassphrase] = useState('');
  const [recovery, setRecovery] = useState('');
  const [drop, setDrop] = useState(false);
  const busy = rekey.state === 'pending';
  const own = status.method === 'passphrase';
  const recover = status.recoverySet && !drop;
  const ready = (!own || passphrase !== '') && (!recover || recovery !== '');
  const submit = async () => {
    if (busy || !ready) return;
    const wrap = own ? { passphrase } : {};
    const done = await rekey.run(
      status.recoverySet && drop
        ? { ...wrap, dropRecovery: true }
        : { ...wrap, ...(recover ? { recoveryPassphrase: recovery } : {}) },
    );
    if (!done) return;
    toast({ title: t('vault.rekeyed', { count: done.rewrapped }), tone: 'success' });
    onClose();
  };
  return (
    <Dialog
      open
      busy={busy}
      onOpenChange={(open) => (open ? undefined : onClose())}
      title={t('vault.rekeyTitle')}
      description={t('vault.rekeyHint')}
      closeLabel={t('common:actions.close')}
      footer={
        <DialogActions
          form={form}
          label={t('vault.rekey')}
          pending={busy}
          disabled={!ready}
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
        {own ? (
          <PassphraseField
            label={t('vault.passphrase')}
            value={passphrase}
            onChange={setPassphrase}
          />
        ) : null}
        {recover ? (
          <PassphraseField
            label={t('vault.recoveryPassphrase')}
            value={recovery}
            onChange={setRecovery}
          />
        ) : null}
        {status.recoverySet ? (
          <Checkbox
            label={t('vault.dropRecovery')}
            description={t('vault.dropRecoveryHint')}
            checked={drop}
            onCheckedChange={(next) => setDrop(next === true)}
          />
        ) : null}
        <VaultError error={rekey.error} />
      </form>
    </Dialog>
  );
}
