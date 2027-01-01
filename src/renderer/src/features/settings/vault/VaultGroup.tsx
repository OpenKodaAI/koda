import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Badge, Button, ConfirmDialog, Timestamp } from '@/design-system/primitives';
import { useCommand, useDataLayer, useQuery } from '@/services';
import { SettingGroup } from '../components/SettingGroup';
import { SettingRow } from '../components/SettingRow';
import { useDialogTrigger } from '../lib/use-dialog-trigger';
import { GroupNotice } from '../safety/GroupNotice';
import { ProtectionDialog } from './ProtectionDialog';
import { RecoveryDialog } from './RecoveryDialog';
import { RekeyDialog } from './RekeyDialog';
import { closedState, UnlockVault, type VaultStatus } from './UnlockVault';

type Asking = 'protection' | 'recovery' | 'rekey' | 'drop';

/** Settings → Privacy & data: the state of the vault and its keys (L03 §9). Not on a phone. */
export function VaultGroup() {
  return useDataLayer().target === 'pwa' ? null : <LocalVault />;
}

function LocalVault() {
  const status = useQuery('vault.status', {});
  return (
    <SettingGroup id="vault">
      <GroupNotice query={status}>
        {status.data ? <VaultRows status={status.data} /> : null}
      </GroupNotice>
    </SettingGroup>
  );
}

function VaultRows({ status }: { status: VaultStatus }) {
  const { t } = useTranslation('settings');
  const closed = closedState(status);
  if (closed) {
    return (
      <SettingRow
        id="vaultProtection"
        description={<p className="text-xs text-fg-muted">{t(`vault.about.${closed}`)}</p>}
        below={<UnlockVault status={status} />}
      >
        <Badge size="sm" dot tone="warning">
          {t(`vault.state.${closed}`)}
        </Badge>
      </SettingRow>
    );
  }
  if (status.state !== 'unlocked' || !status.method) {
    return <p className="py-3 text-sm text-fg-muted">{t('vault.state.uninitialized')}</p>;
  }
  return <OpenRows status={status} method={status.method} />;
}

function OpenRows({
  status,
  method,
}: {
  status: VaultStatus;
  method: NonNullable<VaultStatus['method']>;
}) {
  const { t } = useTranslation('settings');
  const [asking, setAsking] = useState<Asking>();
  const trigger = useDialogTrigger(asking !== undefined);
  const recovery = useCommand('vault.setRecoveryPassphrase');
  const close = () => setAsking(undefined);
  const ask = (what: Asking, label: string) => (
    <Button
      size="sm"
      variant="secondary"
      onClick={(event) => {
        trigger.current = event.currentTarget;
        setAsking(what);
      }}
    >
      {label}
    </Button>
  );
  return (
    <>
      <SettingRow
        id="vaultProtection"
        description={<p className="text-xs text-fg-muted">{t(`vault.methodHint.${method}`)}</p>}
      >
        <Badge size="sm" dot tone="success">
          {t(`vault.method.${method}`)}
        </Badge>
        {ask('protection', t('actions.change'))}
      </SettingRow>
      <SettingRow id="vaultRecovery">
        {status.recoverySet ? ask('drop', t('vault.removeRecovery')) : null}
        {ask('recovery', t(status.recoverySet ? 'actions.change' : 'vault.set'))}
      </SettingRow>
      <SettingRow
        id="vaultRekey"
        below={
          status.keyCreatedAt ? (
            <p className="text-xs text-fg-muted">
              {t('vault.keySince')} <Timestamp date={status.keyCreatedAt} />
            </p>
          ) : null
        }
      >
        {ask('rekey', t('vault.rekey'))}
      </SettingRow>
      {asking === 'protection' ? <ProtectionDialog now={method} onClose={close} /> : null}
      {asking === 'recovery' ? <RecoveryDialog isSet={status.recoverySet} onClose={close} /> : null}
      {asking === 'rekey' ? <RekeyDialog status={status} onClose={close} /> : null}
      <ConfirmDialog
        open={asking === 'drop'}
        onOpenChange={(open) => (open ? undefined : close())}
        title={t('vault.dropTitle')}
        description={t('vault.dropRecoveryHint')}
        confirmLabel={t('vault.removeRecovery')}
        cancelLabel={t('common:actions.cancel')}
        onConfirm={async () => {
          await recovery.run({ remove: true });
        }}
      />
    </>
  );
}
