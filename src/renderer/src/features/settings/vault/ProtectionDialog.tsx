import { useId, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Dialog, RadioGroup, toast } from '@/design-system/primitives';
import { useCommand } from '@/services';
import { DialogActions } from '../safety/DialogActions';
import { NewPassphraseFields, useNewPassphrase } from './new-passphrase';
import type { VaultStatus } from './UnlockVault';
import { VaultError } from './vault-error';

type Method = NonNullable<VaultStatus['method']>;

/** Who opens the vault: this computer by itself, or a passphrase at each start (L03 §5.2). */
export function ProtectionDialog({ now, onClose }: { now: Method; onClose: () => void }) {
  const { t } = useTranslation('settings');
  const form = useId();
  const setup = useCommand('vault.setup');
  const draft = useNewPassphrase();
  const [method, setMethod] = useState<Method>(now);
  const busy = setup.state === 'pending';
  const submit = async () => {
    if (busy) return;
    const passphrase = method === 'passphrase' ? draft.take() : '';
    if (passphrase === undefined) return;
    const saved = await setup.run(
      method === 'passphrase' ? { method, passphrase } : { method: 'safe-storage' },
    );
    if (!saved) return;
    toast({ title: t('vault.protectionSaved'), tone: 'success' });
    onClose();
  };
  return (
    <Dialog
      open
      busy={busy}
      onOpenChange={(open) => (open ? undefined : onClose())}
      title={t('vault.protectionTitle')}
      closeLabel={t('common:actions.close')}
      footer={
        <DialogActions
          form={form}
          label={t('common:actions.save')}
          pending={busy}
          disabled={method === 'safe-storage' && now === method}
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
        <RadioGroup<Method>
          variant="card"
          aria-label={t('vault.protectionTitle')}
          value={method}
          onValueChange={setMethod}
          options={(['safe-storage', 'passphrase'] as const).map((value) => ({
            value,
            label: t(`vault.method.${value}`),
            description: t(`vault.methodHint.${value}`),
          }))}
        />
        {method === 'passphrase' ? <NewPassphraseFields draft={draft} /> : null}
        <VaultError error={setup.error} />
      </form>
    </Dialog>
  );
}
