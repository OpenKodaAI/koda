import { KeyRound } from 'lucide-react';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Button, Field, Input } from '@/design-system/primitives';
import type { VaultGateState } from '../lib/use-vault-gate';

export interface PassphraseCardProps {
  state: Extract<VaultGateState, 'passphrase' | 'later'>;
  onSubmit: (passphrase: string) => Promise<void>;
}

/** Shortest passphrase the vault accepts (L03 §5.1). */
export const PASSPHRASE_MIN = 12;

/**
 * L03's passphrase set-up card, shown before any key field when the OS keyring is unavailable
 * (L26 §4.1). The passphrase lives in this component only and goes straight to `vault.setup`.
 */
export function PassphraseCard({ state, onSubmit }: PassphraseCardProps) {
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

  if (state === 'later') {
    return (
      <div className="flex flex-col gap-2 rounded-lg border border-line bg-surface p-4">
        <p className="flex items-center gap-2 text-sm font-medium text-fg">
          <KeyRound strokeWidth={1.75} className="size-4 text-fg-muted" />
          {t('vault.title')}
        </p>
        <p className="text-sm text-fg-secondary">{t('vault_later_permissions')}</p>
      </div>
    );
  }

  return (
    <form
      className="flex flex-col gap-3 rounded-lg border border-line bg-surface p-4"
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
      <div className="flex flex-col gap-1">
        <p className="flex items-center gap-2 text-sm font-medium text-fg">
          <KeyRound strokeWidth={1.75} className="size-4 text-fg-muted" />
          {t('vault.title')}
        </p>
        <p className="text-sm text-fg-secondary">{t('vault.description')}</p>
      </div>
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
      <div>
        <Button type="submit" variant="secondary" loading={busy}>
          {t('vault.set')}
        </Button>
      </div>
    </form>
  );
}
