import { useId, useState, type FormEvent, type ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import { Button, toast } from '@/design-system/primitives';
import { useCommand, type OutputOf } from '@/services';
import { NewPassphraseFields, PassphraseField, useNewPassphrase } from './new-passphrase';
import { VaultError } from './vault-error';

export type VaultStatus = OutputOf<'vault.status'>;
/** The states in which no secret can be read (L03 §4.1). */
export type ClosedVault = 'locked' | 'unreadable' | 'unavailable';

export const closedState = (status: VaultStatus | undefined): ClosedVault | undefined =>
  status?.state === 'locked' || status?.state === 'unreadable' || status?.state === 'unavailable'
    ? status.state
    : undefined;

interface FormProps {
  children: ReactNode;
  error: Parameters<typeof VaultError>[0]['error'];
  label: string;
  busy: boolean;
  onSubmit: () => void;
}

function VaultForm({ children, error, label, busy, onSubmit }: FormProps) {
  const submit = (event: FormEvent) => {
    event.preventDefault();
    if (!busy) onSubmit();
  };
  return (
    <form className="flex flex-col gap-3" onSubmit={submit}>
      {children}
      <VaultError error={error} />
      <div>
        <Button type="submit" variant="primary" loading={busy}>
          {label}
        </Button>
      </div>
    </form>
  );
}

/** The OS has no safe place for the key: a passphrase of the person takes its place. */
function ChoosePassphrase() {
  const { t } = useTranslation('settings');
  const setup = useCommand('vault.setup');
  const draft = useNewPassphrase();
  const submit = async () => {
    const passphrase = draft.take();
    if (passphrase) await setup.run({ method: 'passphrase', passphrase });
  };
  return (
    <VaultForm
      error={setup.error}
      label={t('vault.choose')}
      busy={setup.state === 'pending'}
      onSubmit={() => void submit()}
    >
      <NewPassphraseFields draft={draft} />
    </VaultForm>
  );
}

/** Asks for one passphrase: that of the vault, or the recovery one. */
function EnterPassphrase({ way }: { way: 'passphrase' | 'recovery' }) {
  const { t } = useTranslation('settings');
  const unlock = useCommand('vault.unlock');
  const [value, setValue] = useState('');
  return (
    <VaultForm
      error={unlock.error}
      label={t('vault.unlock')}
      busy={unlock.state === 'pending'}
      onSubmit={() => {
        if (!value) return;
        void unlock.run(way === 'recovery' ? { recoveryPassphrase: value } : { passphrase: value });
      }}
    >
      <PassphraseField
        label={t(way === 'recovery' ? 'vault.recoveryPassphrase' : 'vault.passphrase')}
        value={value}
        onChange={setValue}
      />
    </VaultForm>
  );
}

/** The way out when no passphrase helps. The question with the consequences is one of the system. */
function ResetVault() {
  const { t } = useTranslation('settings');
  const reset = useCommand('vault.reset', { cancelNotice: false });
  const run = async () => {
    const done = await reset.run({ confirm: 'RESET' });
    if (done) toast({ title: t('vault.resetDone', { count: done.orphaned }), tone: 'warning' });
  };
  return (
    <div className="flex flex-col items-start gap-2 border-t border-line pt-3">
      <p className="text-xs text-fg-muted">{t('vault.resetHint')}</p>
      <Button
        size="sm"
        variant="danger"
        loading={reset.state === 'pending'}
        onClick={() => void run()}
      >
        {t('vault.reset')}
      </Button>
    </div>
  );
}

/** What a closed vault needs, in the order of L03 §5.2: try again, recovery passphrase, reset. */
export function UnlockVault({ status }: { status: VaultStatus }) {
  const { t } = useTranslation('settings');
  const retry = useCommand('vault.unlock');
  const [recovering, setRecovering] = useState(false);
  const recoveryId = useId();
  const state = closedState(status);
  if (state === undefined) return null;
  if (state === 'unavailable') return <ChoosePassphrase />;
  const byPassphrase = status.method === 'passphrase';
  return (
    <div className="flex flex-col gap-4">
      {byPassphrase && !recovering ? (
        <EnterPassphrase way="passphrase" />
      ) : byPassphrase ? null : (
        <div className="flex flex-col items-start gap-2">
          <Button
            variant="primary"
            loading={retry.state === 'pending'}
            onClick={() => void retry.run({ retryKeychain: true })}
          >
            {t('vault.tryAgain')}
          </Button>
          <VaultError error={retry.error} />
        </div>
      )}
      {status.recoverySet ? (
        <div className="flex flex-col items-start gap-3">
          <Button
            size="sm"
            variant="ghost"
            aria-expanded={recovering}
            aria-controls={recoveryId}
            onClick={() => setRecovering((now) => !now)}
          >
            {t(recovering && byPassphrase ? 'vault.usePassphrase' : 'vault.useRecovery')}
          </Button>
          <div id={recoveryId} className="w-full" hidden={!recovering}>
            {recovering ? <EnterPassphrase way="recovery" /> : null}
          </div>
        </div>
      ) : (
        <p className="text-xs text-fg-muted">{t('vault.noRecovery')}</p>
      )}
      <ResetVault />
    </div>
  );
}
