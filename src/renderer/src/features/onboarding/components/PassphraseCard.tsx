import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Button, Field, Input } from '@/design-system/primitives';

export interface PassphraseCardProps {
  onSubmit: (passphrase: string) => Promise<void>;
}

/** Shortest passphrase the vault accepts (L03 §5.1). */
export const PASSPHRASE_MIN = 12;

/**
 * L03's passphrase set-up, shown before any key field when the OS keyring is unavailable
 * (L26 §4.1). The passphrase lives in this component only and goes straight to `vault.setup`.
 */
export function PassphraseCard({ onSubmit }: PassphraseCardProps) {
  const { t } = useTranslation('onboarding');
  const [passphrase, setPassphrase] = useState('');
  const [confirm, setConfirm] = useState('');
  const [busy, setBusy] = useState(false);
  const [touched, setTouched] = useState(false);
  const short = passphrase.length < PASSPHRASE_MIN;
  const mismatch = confirm !== passphrase;
  const error = !touched
    ? undefined
    : short
      ? t('vault.tooShort', { count: PASSPHRASE_MIN })
      : mismatch
        ? t('vault.mismatch')
        : undefined;

  return (
    <form
      className="flex w-full max-w-sm flex-col gap-5"
      onSubmit={(event) => {
        event.preventDefault();
        setTouched(true);
        if (short || mismatch) return;
        setBusy(true);
        onSubmit(passphrase).then(
          () => setBusy(false),
          () => setBusy(false),
        );
      }}
    >
      <Field label={t('vault.passphrase')} hint={t('vault.hint', { count: PASSPHRASE_MIN })}>
        <Input
          type="password"
          autoFocus
          autoComplete="new-password"
          spellCheck={false}
          value={passphrase}
          onChange={(event) => setPassphrase(event.target.value)}
        />
      </Field>
      <Field label={t('vault.confirm')} error={error}>
        <Input
          type="password"
          autoComplete="new-password"
          spellCheck={false}
          value={confirm}
          invalid={error !== undefined}
          onChange={(event) => setConfirm(event.target.value)}
        />
      </Field>
      <Button type="submit" variant="secondary" className="self-center" loading={busy}>
        {t('vault.set')}
      </Button>
    </form>
  );
}
