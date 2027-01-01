import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Field, Input } from '@/design-system/primitives';

/** Shortest passphrase the vault accepts (L03 §5.1). */
export const PASSPHRASE_MIN = 12;

/** Counted as the Core counts it: characters, after NFC. */
const tooShort = (value: string) => [...value.normalize('NFC')].length < PASSPHRASE_MIN;

/** A passphrase that is chosen: written twice, checked before it goes to the Core. */
export function useNewPassphrase() {
  const [value, setValue] = useState('');
  const [again, setAgain] = useState('');
  const [touched, setTouched] = useState(false);
  const problem = tooShort(value) ? 'tooShort' : again !== value ? 'mismatch' : undefined;
  return {
    value,
    setValue,
    again,
    setAgain,
    problem: touched ? problem : undefined,
    /** The passphrase when it may be sent. Shows what is wrong with it otherwise. */
    take: () => {
      setTouched(true);
      return problem ? undefined : value;
    },
  };
}

interface SecretInputProps {
  label: string;
  value: string;
  onChange: (value: string) => void;
  hint?: string;
  error?: string | undefined;
  /** `new` for one that is chosen now, so a password manager offers to make it. */
  kind?: 'new' | 'current';
}

/** One passphrase field. What is typed stays in the component that asked for it. */
export function PassphraseField({
  label,
  value,
  onChange,
  hint,
  error,
  kind = 'current',
}: SecretInputProps) {
  return (
    <Field label={label} {...(hint ? { hint } : {})} {...(error ? { error } : {})}>
      <Input
        type="password"
        autoComplete={`${kind}-password`}
        spellCheck={false}
        value={value}
        onChange={(event) => onChange(event.target.value)}
      />
    </Field>
  );
}

export function NewPassphraseFields({ draft }: { draft: ReturnType<typeof useNewPassphrase> }) {
  const { t } = useTranslation('settings');
  return (
    <>
      <PassphraseField
        kind="new"
        label={t('vault.newPassphrase')}
        value={draft.value}
        onChange={draft.setValue}
        hint={t('vault.atLeast', { count: PASSPHRASE_MIN })}
        error={
          draft.problem === 'tooShort' ? t('vault.tooShort', { count: PASSPHRASE_MIN }) : undefined
        }
      />
      <PassphraseField
        kind="new"
        label={t('vault.confirmPassphrase')}
        value={draft.again}
        onChange={draft.setAgain}
        error={draft.problem === 'mismatch' ? t('vault.mismatch') : undefined}
      />
    </>
  );
}
